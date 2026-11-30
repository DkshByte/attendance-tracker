import { SUB, DAYS, GAZETTED, SEM_START, SEM_END, MIDSEM, MINS } from "./timetable-data.js";
import { ToolError, checkResult } from "./auth.js";
import { calculateSubjectBunkBudget, simulateDateRangeSkip } from "./bunk-math.js";

const DAY_MS = 86400000;
const normalize = value => value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const alias = key => key === "EVSLP" ? "EVSL" : key;

export function validDate(date) {
  return typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)
    && Number.isFinite(Date.parse(`${date}T00:00:00Z`))
    && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
}

export function instituteTime(value = new Date().toISOString()) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/i.test(value)
    || !validDate(value.slice(0, 10)) || !Number.isFinite(Date.parse(value))) {
    throw new ToolError("INVALID_ARGUMENT", "Use an ISO timestamp with Z or an explicit timezone offset.");
  }
  const instant = new Date(value);
  const local = new Date(instant.getTime() + 330 * 60000);
  return { date: local.toISOString().slice(0, 10), minutes: local.getUTCHours() * 60 + local.getUTCMinutes(), instant: instant.toISOString() };
}

function datesBetween(start, end) {
  const dates = [];
  for (let time = Date.parse(`${start}T00:00:00Z`); time <= Date.parse(`${end}T00:00:00Z`); time += DAY_MS) {
    dates.push(new Date(time).toISOString().slice(0, 10));
  }
  return dates;
}

async function readPages(query, operation) {
  const rows = [];
  for (let offset = 0; ; offset += 500) {
    const page = checkResult(await query().range(offset, offset + 499), operation) ?? [];
    rows.push(...page);
    if (page.length < 500) return rows;
  }
}

export async function loadStudent(context, now = instituteTime()) {
  const { supabase, userId, mode } = context;
  let raw;
  if (mode === "key_rpc") {
    raw = checkResult(await supabase.rpc("mcp_get_context"), "Load student calendar and attendance");
  } else {
    const [profile, term] = await Promise.all([
      supabase.from("students").select("sno,name,batch,attendance_cleared_at").eq("claimed_by", userId).maybeSingle(),
      supabase.from("term").select("sem_end").eq("id", true).maybeSingle(),
    ]);
    raw = { profile: checkResult(profile, "Load claimed profile"), term: checkResult(term, "Load term") };
    const end = raw.term?.sem_end || SEM_END;
    const calendar = (table, columns, order = "on_date") => readPages(() => supabase.from(table).select(columns)
      .gte("on_date", SEM_START).lte("on_date", end).order(order), `Load ${table}`);
    const [attendance, holidays, overrides, cancelled] = await Promise.all([
      readPages(() => {
        let query = supabase.from("attendance").select("on_date,slot,mark,subject,updated_at")
          .eq("user_id", userId).gte("on_date", SEM_START).lte("on_date", end).order("on_date").order("slot");
        if (raw.profile?.attendance_cleared_at) query = query.gt("updated_at", raw.profile.attendance_cleared_at);
        return query;
      }, "Load attendance"),
      calendar("cr_holidays", "on_date,kind,name"),
      calendar("class_overrides", "on_date,period,kind,subject,note"),
      calendar("cancelled", "on_date,period,votes"),
    ]);
    Object.assign(raw, { attendance, holidays, overrides, cancelled });
  }
  if (!raw?.profile) throw new ToolError("PROFILE_REQUIRED", "Claim your roster name in the Bunkr web app before connecting MCP.");
  if (!["F1", "F2"].includes(raw.profile.batch)) throw new ToolError("BATCH_REQUIRED", "Choose F1 or F2 on your roster profile first.");
  const end = raw.term?.sem_end || SEM_END;
  if (!validDate(end) || end < SEM_START) throw new ToolError("SCHEMA_MISMATCH", "The configured term end is invalid for this published timetable.");
  const state = { ...raw, now, end, context, warnings: ["Cloud records only; unsynchronized browser marks are not visible."] };
  if (!raw.term) state.warnings.push("Semester end uses the published fallback: " + SEM_END);
  state.closed = new Map(GAZETTED.map(([date, name]) => [date, name]));
  for (const holiday of raw.holidays ?? []) {
    if (holiday.kind === "open") state.closed.delete(holiday.on_date);
    if (holiday.kind === "closed") state.closed.set(holiday.on_date, holiday.name);
  }
  for (const date of datesBetween(MIDSEM.from, MIDSEM.to)) state.closed.set(date, "Mid-semester exams; no regular classes");
  state.overrides = new Map((raw.overrides ?? []).map(row => [`${row.on_date}|${row.period}`, row]));
  state.votes = new Map((raw.cancelled ?? []).map(row => [`${row.on_date}|${row.period}`, row.votes]));
  state.marks = new Map();
  let invalid = 0;
  for (const row of raw.attendance ?? []) {
    const session = sessionsOn(state, row.on_date).find(session => session.slot === row.slot);
    if (!session || row.on_date > now.date || !["P", "A", "C", "X"].includes(row.mark)
      || (row.on_date === now.date && session.start > now.minutes && ["P", "A"].includes(row.mark))
      || (row.mark !== "X" && alias(row.subject) !== session.key && alias(row.subject) !== session.teaching_key)) {
      invalid++;
      continue;
    }
    if (row.mark !== "X") state.marks.set(`${row.on_date}|${row.slot}`, row);
  }
  if (invalid) state.warnings.push(`${invalid} invalid or future attendance records were excluded.`);
  state.subjects = Object.entries(SUB).filter(([, subject]) => !subject.noAtt).map(([key, subject]) => ({
    key, name: subject.name, short: subject.short, code: subject.code, teacher: subject.fac, lab: !!subject.lab,
    attended: 0, heldSoFar: 0, stillToCome: 0, unmarked_started: 0,
  }));
  const byKey = new Map(state.subjects.map(subject => [subject.key, subject]));
  for (const [id, mark] of state.marks) {
    if (!["P", "A"].includes(mark.mark)) continue;
    const [date, slot] = id.split("|");
    const session = sessionsOn(state, date).find(session => session.slot === Number(slot));
    const subject = byKey.get(session?.key);
    if (!subject || session.cancelled) continue;
    subject.heldSoFar++;
    if (mark.mark === "P") subject.attended++;
  }
  for (const date of datesBetween(SEM_START, end)) {
    for (const session of sessionsOn(state, date)) {
      const subject = byKey.get(session.key);
      if (!subject || session.cancelled || state.marks.has(`${date}|${session.slot}`)) continue;
      if (date >= now.date) subject.stillToCome++;
      if (date < now.date || (date === now.date && session.start <= now.minutes)) subject.unmarked_started++;
    }
  }
  if (state.subjects.some(subject => subject.unmarked_started)) state.warnings.push("Started sessions have unrecorded attendance; budgets are conditional on recorded marks and the remaining schedule.");
  return state;
}

export function sessionsOn(state, date) {
  if (!validDate(date) || date < SEM_START || date > state.end) return [];
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const day = DAYS[weekday - 1];
  if (!day) return [];
  return day.items.map((item, slot) => {
    const key = item.k ?? item.split?.[state.profile.batch];
    const override = state.overrides.get(`${date}|${item.i}`);
    const cancelled = state.closed.has(date) || (override ? override.kind === "off" : (state.votes.get(`${date}|${item.i}`) ?? 0) >= 3);
    const teaching_key = override?.kind === "swap" && SUB[override.subject] ? override.subject : key;
    return {
      key, teaching_key, slot, period: item.i, span: item.span ?? 1,
      start: MINS[item.i < 3 ? item.i : item.i + 1],
      end: MINS[(item.i + (item.span ?? 1) - 1 < 3 ? item.i + (item.span ?? 1) - 1 : item.i + (item.span ?? 1)) + 1],
      cancelled,
    };
  });
}

export function matchSubjects(subjects, query) {
  if (!query?.trim()) return [];
  const needle = normalize(alias(query.trim().toUpperCase()));
  const labels = subject => [subject.key, subject.name, subject.short, subject.code].map(normalize);
  const exact = subjects.filter(subject => [subject.key, subject.name, subject.code].map(normalize).includes(needle));
  if (exact.length) return exact;
  return subjects.filter(subject => labels(subject).some(label => label.includes(needle)
    || needle.split(" ").every(word => label.includes(word))));
}

export function subjectResult(subject, weeksRemaining = null) {
  return { ...subject, budget: calculateSubjectBunkBudget({ ...subject, weeksRemaining }) };
}

export function subjectMath(state, query, weeksRemaining) {
  const subjects = query === undefined ? state.subjects : matchSubjects(state.subjects, query);
  if (!subjects.length) return { ok: false, message: "No matching subject. Use one of these exact names.", valid_subject_names: state.subjects.map(subject => subject.name) };
  const summary = state.subjects.reduce((sum, subject) => ({
    attended: sum.attended + subject.attended, heldSoFar: sum.heldSoFar + subject.heldSoFar,
    stillToCome: sum.stillToCome + subject.stillToCome,
  }), { attended: 0, heldSoFar: 0, stillToCome: 0 });
  return {
    as_of: state.now.instant, timezone: "Asia/Kolkata", batch: state.profile.batch,
    subjects: subjects.map(subject => subjectResult(subject, weeksRemaining)),
    overall: query === undefined ? {
      ...summary, budget: calculateSubjectBunkBudget({ ...summary, weeksRemaining }),
      every_subject_reachable: state.subjects.every(subject => calculateSubjectBunkBudget(subject).status_tag !== "IMPOSSIBLE_TO_REACH_75"),
      note: "Overall percentage is informational; one subject's skip budget cannot cover another subject.",
    } : null,
    warnings: state.warnings,
  };
}

export function corridorStatus(state) {
  const sessions = sessionsOn(state, state.now.date).filter(session => !session.cancelled);
  const current = sessions.find(session => session.start <= state.now.minutes && state.now.minutes < session.end);
  const next = sessions.find(session => session.start > state.now.minutes);
  const describe = session => {
    if (!session) return null;
    const metadata = SUB[session.teaching_key];
    const subject = state.subjects.find(subject => subject.key === session.key);
    const budget = subject ? calculateSubjectBunkBudget(subject) : null;
    const marked = state.marks.has(`${state.now.date}|${session.slot}`);
    return { ...session, subject_name: metadata.name, teacher: metadata.fac, attendance_subject_key: session.key,
      attendance_tracked: !!subject, already_marked: marked, budget,
      can_safely_skip: subject && !marked && budget.semester_end_skips_left >= 1
        ? budget.next_class_skip_impact.status_tag_after_skip !== "IMPOSSIBLE_TO_REACH_75" : false };
  };
  const status = !sessions.length ? "HOLIDAY_OR_WEEKEND"
    : state.now.minutes < MINS[0] ? "BEFORE_COLLEGE"
      : current ? "IN_CLASS"
        : state.now.minutes >= Math.max(...sessions.map(session => session.end)) ? "AFTER_COLLEGE" : "FREE_PERIOD_OR_LUNCH";
  return {
    as_of: state.now.instant, timezone: "Asia/Kolkata", date: state.now.date, status,
    holiday: state.closed.get(state.now.date) ?? null,
    minutes_remaining: current ? current.end - state.now.minutes : next ? next.start - state.now.minutes : 0,
    current_class: describe(current), next_class: describe(next), warnings: state.warnings,
  };
}

export function simulateTrip(state, startDate, endDate) {
  if (!validDate(startDate) || !validDate(endDate) || startDate > endDate) throw new ToolError("INVALID_ARGUMENT", "Use a valid inclusive YYYY-MM-DD range with start_date <= end_date.");
  if (startDate < state.now.date || startDate < SEM_START || endDate > state.end) throw new ToolError("OUTSIDE_TERM", `Choose future dates within ${SEM_START} through ${state.end}.`);
  const empty = simulateDateRangeSkip({ subjects: state.subjects, timetable: [], holidays: [], startDate, endDate });
  const missed = new Map(state.subjects.map(subject => [subject.key, 0]));
  const excluded = [];
  // Enumerate actual dated sessions before applying the shared math.
  const holidayDates = [];
  for (const date of datesBetween(startDate, endDate)) {
    if (state.closed.has(date)) { holidayDates.push(date); continue; }
    const eligible = [];
    for (const session of sessionsOn(state, date)) {
      if (!missed.has(session.key)) continue;
      if (session.cancelled || state.marks.has(`${date}|${session.slot}`) || (date === state.now.date && session.start <= state.now.minutes)) {
        excluded.push({ date, slot: session.slot, subject_key: session.key });
        continue;
      }
      eligible.push({ k: session.key });
    }
    const day = new Date(`${date}T00:00:00Z`).getUTCDay();
    const simulated = simulateDateRangeSkip({ subjects: state.subjects, timetable: { [day]: eligible },
      holidays: [], startDate: date, endDate: date });
    simulated.subjects.forEach((subject, index) => {
      const key = state.subjects[index].key;
      missed.set(key, missed.get(key) + subject.classes_missed_in_window);
    });
  }
  const results = state.subjects.map(subject => {
    const count = missed.get(subject.key);
    const before = calculateSubjectBunkBudget(subject);
    const effectiveMissed = Math.min(subject.stillToCome, count);
    return { subject_name: subject.name, classes_missed_in_window: count, before,
      after: calculateSubjectBunkBudget({ attended: subject.attended,
        heldSoFar: subject.heldSoFar + effectiveMissed, stillToCome: subject.stillToCome - effectiveMissed }),
      exceeds_skip_budget: count > before.semester_end_skips_left };
  });
  const safe = results.filter(subject => subject.classes_missed_in_window > 0).every(subject => !subject.exceeds_skip_budget && subject.after.status_tag !== "IMPOSSIBLE_TO_REACH_75");
  return { ...empty, holiday_dates_skipped: holidayDates, subjects: results, is_safe_to_take_trip: safe,
    has_zero_buffer_warning: safe && results.some(subject => subject.classes_missed_in_window > 0 && subject.after.semester_end_skips_left === 0),
    excluded, warnings: state.warnings };
}

export async function markAttendance(state, subjectName, status, date = state.now.date) {
  const matches = matchSubjects(state.subjects, subjectName);
  if (matches.length !== 1) return { ok: false,
    message: matches.length ? "More than one subject matches. Ask the student to choose an exact name before writing." : "No matching subject. Choose an exact name before writing.",
    valid_subject_names: (matches.length ? matches : state.subjects).map(subject => subject.name) };
  if (!validDate(date) || date < SEM_START || date > state.end || date > state.now.date) throw new ToolError("INVALID_ARGUMENT", "Attendance must refer to a real class date within the term that is not in the future.");
  const subject = matches[0];
  const sessions = sessionsOn(state, date).filter(session => session.key === subject.key && !session.cancelled);
  if (sessions.length !== 1) throw new ToolError("NO_UNIQUE_SESSION", "There is no unique running session for that subject on that date. Choose its actual class date.");
  const session = sessions[0];
  if (date === state.now.date && session.start > state.now.minutes) throw new ToolError("CLASS_NOT_STARTED", "This class has not started yet; attendance cannot be marked in advance.");
  const mark = status === "present" ? "P" : "A";
  const existing = state.marks.get(`${date}|${session.slot}`);
  const before = calculateSubjectBunkBudget(subject);
  if (existing?.mark === mark) return { ok: true, changed: false, date, slot: session.slot, subject_name: subject.name, before, after: before, warnings: state.warnings };
  const { supabase, userId, mode } = state.context;
  const result = mode === "key_rpc"
    ? await supabase.rpc("mcp_mark_attendance", { p_on_date: date, p_slot: session.slot, p_subject: subject.key, p_mark: mark })
    : await supabase.from("attendance").upsert({ user_id: userId, on_date: date, slot: session.slot, subject: subject.key, mark },
      { onConflict: "user_id,on_date,slot" }).eq("user_id", userId).select("on_date,slot,mark,subject,updated_at").single();
  const persisted = checkResult(result, "Save attendance");
  if (!persisted) throw new ToolError("WRITE_FAILED", "No attendance row was returned; the mark was not confirmed.");
  const refreshed = await loadStudent(state.context, state.now);
  const updated = refreshed.subjects.find(candidate => candidate.key === subject.key);
  return { ok: true, changed: true, date, slot: session.slot, subject_name: subject.name,
    before, after: calculateSubjectBunkBudget(updated), warnings: refreshed.warnings };
}
