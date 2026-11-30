// Published Sec F IT-I metadata from timetable.html; update together when the schedule changes.
export const SUB = {
  PPS:   { line:"pps", short:"PPS",            code:"ICT 101 T", name:"Programming for Problem Solving", fac:"Ms. Alka" },
  PPSLAB:{ line:"pps", short:"PPS Lab",        code:"ICT 151",   name:"Programming for Problem Solving — practical", fac:"Mr. Sharat Srivastava", lab:true },
  BEE:   { line:"bee", short:"BEE",            code:"ICT 103 T", name:"Basics of Electrical Engineering", fac:"Mr. Kumar Gaurav" },
  BEELAB:{ line:"bee", short:"BEE Lab",        code:"ICT 103 P", name:"Basics of Electrical Engineering — practical", fac:"Mr. Kumar Gaurav", lab:true },
  PHL:   { line:"phy", short:"Physics",        code:"ICT 111 T", name:"Engineering Physics I", fac:"Dr. Mamta Gupta" },
  PHP:   { line:"phy", short:"Physics Lab",    code:"ICT 111 P", name:"Engineering Physics Lab I", fac:"Dr. Mamta Gupta", lab:true },
  SMT:   { line:"smt", short:"SMT",            code:"ICT 107",   name:"System Modeling Techniques", fac:"Dr. Suryya Farhad" },
  EM:    { line:"em",  short:"Mechanics",      code:"ICT 119",   name:"Engineering Mechanics", fac:"Mr. Naman Bajpai" },
  EGL:   { line:"eg",  short:"Graphics Lab",   code:"ICT 123",   name:"Engineering Graphics I Lab", fac:"Mr. Naman Bajpai", lab:true },
  CSL:   { line:"csl", short:"Comm Skills",    code:"ICT 113",   name:"Communication Skills", fac:"Ms. Isha" },
  PD:    { line:"pd",  short:"Personality Dev", code:"PD",       name:"Personality Development", fac:"Ms. Isha", noAtt:true },
  EVSL:  { line:"evs", short:"EVS",            code:"ICT 117 T",  name:"Environment Studies (lecture)", fac:"Dr. Kavita Gupta" },
  EVSP:  { line:"evs", short:"EVS Lab",        code:"ICT 117 P", name:"Environment Studies Lab", fac:"Dr. Kavita Gupta", lab:true },
};

export const DAYS = [
  { d:"Monday",    short:"Mon", items:[ {i:1,k:"EM"}, {i:2,k:"BEE"}, {i:3,k:"PPS"}, {i:4,k:"CSL"}, {i:5,k:"EVSL"} ] },
  { d:"Tuesday",   short:"Tue", items:[ {i:0,k:"CSL"}, {i:1,span:2,split:{F1:"PHP",F2:"EVSP"}}, {i:3,k:"PHL"}, {i:4,k:"SMT"}, {i:5,span:2,k:"PPSLAB"} ] },
  { d:"Wednesday", short:"Wed", items:[ {i:0,k:"PHL"}, {i:1,k:"EM"}, {i:2,k:"SMT"}, {i:3,k:"PPS"}, {i:4,k:"BEE"}, {i:5,k:"CSL"} ] },
  { d:"Thursday",  short:"Thu", items:[ {i:0,k:"PPS"}, {i:1,span:2,split:{F1:"BEELAB",F2:"PHP"}}, {i:3,k:"EVSL"}, {i:4,k:"BEE"}, {i:5,k:"PHL"}, {i:6,k:"PD"} ] },
  { d:"Friday",    short:"Fri", items:[ {i:0,k:"SMT"}, {i:1,span:2,split:{F1:"EVSP",F2:"BEELAB"}}, {i:3,k:"EM"}, {i:4,k:"EVSL"}, {i:5,span:2,k:"EGL"} ] },
  { d:"Saturday",  short:"Sat", items:[] },
];

export const GAZETTED = [
  ["2026-01-26","Republic Day"], ["2026-03-04","Holi"], ["2026-03-21","Id-ul-Fitr"],
  ["2026-03-26","Ram Navami"], ["2026-03-31","Mahavir Jayanti"], ["2026-04-03","Good Friday"],
  ["2026-05-01","Buddha Purnima"], ["2026-05-27","Id-ul-Zuha (Bakrid)"], ["2026-06-26","Muharram"],
  ["2026-08-15","Independence Day"], ["2026-08-26","Milad-un-Nabi / Id-e-Milad"],
  ["2026-08-28","Raksha Bandhan"], ["2026-09-03","Janmashtami (Smarta)"],
  ["2026-09-04","Janmashtami (Vaishnva)"], ["2026-10-02","Mahatma Gandhi's Birthday"],
  ["2026-10-20","Dussehra"], ["2026-10-26","Maharishi Valmiki's Birthday"],
  ["2026-11-08","Diwali (Deepavali)"], ["2026-11-24","Guru Nanak's Birthday"], ["2026-12-25","Christmas Day"],
];

export const SEM_START = "2026-08-17";
export const SEM_END = "2026-12-11";
export const MIDSEM = { from: "2026-10-05", to: "2026-10-10" };
export const MINS = [495, 550, 605, 660, 690, 745, 800, 855, 910];
