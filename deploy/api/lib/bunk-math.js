// Shared browser/server math: no clock, storage, network, or mutation of inputs.
function finiteNumber(value, fallback = 0) {
  try {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  } catch {
    return fallback;
  }
}

const nonnegative = value => Math.max(0, finiteNumber(value));
const targetOf = value => Math.min(100, Math.max(0, finiteNumber(value ?? 75, 75)));

function countsOf(subject) {
  const heldSoFar = nonnegative(subject.heldSoFar ?? subject.held_so_far);
  return {
    attended: Math.min(nonnegative(subject.attended), heldSoFar),
    heldSoFar,
    stillToCome: nonnegative(subject.stillToCome ?? subject.still_to_come),
  };
}

function budgetStats(attended, heldSoFar, stillToCome, targetPercentage) {
  const current_percentage = heldSoFar === 0
    ? 100 : Number(((attended / heldSoFar) * 100).toFixed(1));
  const total_semester_classes = heldSoFar + stillToCome;
  const min_classes_required_for_target = Math.ceil(total_semester_classes * (targetPercentage / 100));
  const semester_end_skips_left = Math.max(0, attended + stillToCome - min_classes_required_for_target);
  const status_tag = attended + stillToCome < min_classes_required_for_target
    ? "IMPOSSIBLE_TO_REACH_75"
    : semester_end_skips_left === 0
      ? "CRITICAL_NO_SKIPS_LEFT"
      : current_percentage < targetPercentage
        ? "BELOW_75_NOW_BUT_RECOVERABLE"
        : "SAFE_NOW_AND_SEMESTER";
  return {
    current_percentage,
    total_semester_classes,
    min_classes_required_for_target,
    semester_end_skips_left,
    status_tag,
  };
}

/** Accepts camelCase or snake_case counts. Unreachable 100% recovery is Infinity. */
export function calculateSubjectBunkBudget(input = {}) {
  const { attended, heldSoFar, stillToCome } = countsOf(input ?? {});
  const targetPercentage = targetOf(input?.targetPercentage);
  const weeksRemaining = nonnegative(input?.weeksRemaining);
  const stats = budgetStats(attended, heldSoFar, stillToCome, targetPercentage);
  const t = targetPercentage / 100;
  const classes_needed = stats.current_percentage >= targetPercentage || heldSoFar === 0
    ? 0
    : t === 1 ? Infinity : Math.max(0, Math.ceil((t * heldSoFar - attended) / (1 - t)));
  const next = stillToCome > 0
    ? budgetStats(attended, heldSoFar + 1, Math.max(0, stillToCome - 1), targetPercentage)
    : stats;
  const effectiveStillToCome = Math.floor(stillToCome * 0.9);
  const effectiveMinRequired = Math.ceil((heldSoFar + effectiveStillToCome) * t);

  return {
    ...stats,
    classes_needed_in_a_row_for_75_today: classes_needed,
    is_recoverable_within_semester: classes_needed <= stillToCome,
    next_class_skip_impact: {
      has_next_class: stillToCome > 0,
      current_percentage_after_skip: next.current_percentage,
      semester_end_skips_left_after_skip: next.semester_end_skips_left,
      status_tag_after_skip: next.status_tag,
    },
    conservative_skips_left: Math.max(0, attended + effectiveStillToCome - effectiveMinRequired),
    safe_skips_per_week: weeksRemaining > 0
      ? Number((stats.semester_end_skips_left / Math.max(1, weeksRemaining)).toFixed(1)) : null,
  };
}

const DAY_MS = 86_400_000;
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function parseUTCDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  // Offset by a full leap-year cycle to avoid Date.UTC's 1900 bias for 00–99.
  const date = new Date(Date.UTC(year < 100 ? year + 400 : year, month - 1, day));
  date.setUTCFullYear(year);
  return date.toISOString().slice(0, 10) === value ? date.getTime() : null;
}

function weekdayOf(value) {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 6) return value;
  if (typeof value !== "string") return -1;
  const day = value.toLowerCase();
  if (/^[0-6]$/.test(day)) return Number(day);
  return WEEKDAYS.findIndex(name => day === name || day === name.slice(0, 3));
}

const subjectId = subject => typeof subject === "string" ? subject
  : subject?.subject_key ?? subject?.key ?? subject?.k ?? subject?.subject_name ?? subject?.name ?? subject?.subject;

function scheduleOf(timetable) {
  const schedule = Array.from({ length: 7 }, () => []);
  // App DAYS records ({d, items:[{k, span?}]}) or weekday-keyed arrays.
  // Split labs must already be resolved to one k by the caller's selected batch.
  const days = Array.isArray(timetable) ? timetable
    : timetable && typeof timetable === "object"
      ? Object.entries(timetable).map(([day, items]) => ({ day, items })) : [];
  for (const day of days) {
    const weekday = weekdayOf(day?.d ?? day?.day ?? day?.day_of_week);
    if (weekday < 0) continue;
    const items = day.items ?? day.classes ?? [day];
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      if (item?.noAtt || item?.attendance_tracked === false) continue;
      const id = subjectId(item);
      if (typeof id === "string") schedule[weekday].push(id);
    }
  }
  return schedule;
}

/**
 * Inclusive UTC calendar window; total_days includes weekends and holidays.
 * Holidays accept ISO strings, {date}, or the spec's {on_date} records.
 * Invalid/reversed ranges return zero days, unchanged budgets, and safety false.
 * Subjects are an array with name/subject_name and optionally key/subject_key.
 */
export function simulateDateRangeSkip(input = {}) {
  const { subjects, timetable, holidays, startDate, endDate } = input ?? {};
  const targetPercentage = targetOf(input?.targetPercentage);
  const start = parseUTCDate(startDate);
  const end = parseUTCDate(endDate);
  const validRange = start !== null && end !== null && start <= end;
  const holidayDates = new Set();
  for (const holiday of Array.isArray(holidays) ? holidays : []) {
    const date = typeof holiday === "string" ? holiday : holiday?.date ?? holiday?.on_date;
    if (parseUTCDate(date) !== null) holidayDates.add(date);
  }
  const schedule = scheduleOf(timetable);
  const missed = new Map();
  const holiday_dates_skipped = [];
  const total_days = validRange ? Math.round((end - start) / DAY_MS) + 1 : 0;
  for (let time = start; validRange && time <= end; time += DAY_MS) {
    const date = new Date(time);
    const iso = date.toISOString().slice(0, 10);
    if (holidayDates.has(iso)) {
      holiday_dates_skipped.push(iso);
      continue;
    }
    for (const id of schedule[date.getUTCDay()]) missed.set(id, (missed.get(id) ?? 0) + 1);
  }
  const results = (Array.isArray(subjects) ? subjects : [])
    .filter(subject => subject && typeof subject === "object")
    .map(subject => {
      const counts = countsOf(subject);
      const before = calculateSubjectBunkBudget({ ...counts, targetPercentage });
      const ids = new Set([subject.subject_key, subject.key, subject.subject_name, subject.name]
        .filter(id => typeof id === "string"));
      const classes_missed_in_window = [...ids].reduce((sum, id) => sum + (missed.get(id) ?? 0), 0);
      const effective_missed = Math.min(counts.stillToCome, classes_missed_in_window);
      const after = calculateSubjectBunkBudget({
        attended: counts.attended,
        heldSoFar: counts.heldSoFar + effective_missed,
        stillToCome: counts.stillToCome - effective_missed,
        targetPercentage,
      });
      return {
        subject_name: subject.subject_name ?? subject.name ?? subject.subject_key ?? subject.key ?? "",
        classes_missed_in_window,
        before,
        after,
        exceeds_skip_budget: classes_missed_in_window > before.semester_end_skips_left,
      };
    });
  const missedSubjects = results.filter(subject => subject.classes_missed_in_window > 0);
  const is_safe_to_take_trip = validRange && missedSubjects.every(subject =>
    !subject.exceeds_skip_budget && subject.after.status_tag !== "IMPOSSIBLE_TO_REACH_75");
  return {
    start_date: start === null ? null : startDate,
    end_date: end === null ? null : endDate,
    total_days,
    holiday_dates_skipped,
    subjects: results,
    is_safe_to_take_trip,
    has_zero_buffer_warning: is_safe_to_take_trip && missedSubjects.some(subject =>
      subject.after.semester_end_skips_left === 0),
  };
}
