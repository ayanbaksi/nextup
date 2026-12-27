// Patient-facing words in English, Hindi and Bengali. Shared by the server (push alerts)
// and the browser (join, ticket, kiosk and board screens).

export const LANGS = [
  { code: 'en', name: 'English', speech: 'en-IN' },
  { code: 'hi', name: 'हिन्दी', speech: 'hi-IN' },
  { code: 'bn', name: 'বাংলা', speech: 'bn-IN' },
];

const en = {
  waitingNow: 'Waiting now',
  expectedWait: 'Expected wait',
  whichLine: 'What are you here for?',
  yourName: 'Your first name (optional)',
  namePlaceholder: 'So the staff can greet you',
  getToken: 'Get my token',
  gettingToken: 'Getting your token',
  keepOpen: 'Keep this page open, or turn on alerts. It updates by itself and rings when it is your turn. Your name is shown only to staff.',
  intakeClosed: 'This clinic is not giving out new tokens right now.',
  token: 'Token',
  youAreNext: 'You are next',
  ahead: (n) => (n === 1 ? '1 person ahead of you' : `${n} people ahead of you`),
  wait: (w) => `Expected wait: ${w}`,
  paused: 'This line is paused right now.',
  goTo: (c) => `Go to ${c} now`,
  showToken: 'Show this token at the door.',
  heldNote: 'You were called while away, so you are back in line a few places down.',
  priorityNote: 'Priority token',
  visitDone: 'Visit complete. Take care.',
  missed: 'You were called but missed it',
  missedHelp: 'Ask at the front desk. They can put you back in line.',
  left: 'You left the line',
  movedTo: (line, token) => `Next stop: ${line}. Your new token is ${token}.`,
  alertsOn: 'Alerts are on. You can lock your phone; it will buzz when you are called.',
  alertsBlocked: 'Notifications are blocked in this browser, so keep this page open to hear the chime.',
  turnOnAlerts: 'Alert me when it is my turn',
  cantWait: "I can't wait any more",
  leaveQ: (t) => `Leave the line? You would lose token ${t}.`,
  leave: 'Leave the line',
  stay: 'Stay in line',
  nowServing: 'Now at the counters',
  free: 'Free',
  closed: 'Closed',
  newToken: 'Get a new token',
  rateVisit: 'How was the wait today?',
  thanks: 'Thank you for telling us.',
  pushCalledTitle: (t) => `Token ${t}: your turn`,
  pushCalledBody: (c) => `Please go to ${c}.`,
  pushSoonTitle: 'Almost your turn',
  pushSoonBody: 'One person is ahead of you. Please head back to the waiting area.',
  pushRecallBody: (c) => `You are being called again to ${c}.`,
  pushMovedTitle: (t) => `Your new token is ${t}`,
  pushMovedBody: (line) => `Please wait for ${line}.`,
  announce: (spoken, counter) => `Token ${spoken}, please go to ${counter}.`,
  digits: ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'],
  kioskTitle: 'Take a token',
  kioskPrinted: 'Here is your token',
  kioskScan: 'Scan the code on the slip to follow your place on your phone.',
  next: 'Next',
  scanToJoin: 'Scan to join the line from your phone',
  awayQ: 'How far away are you?',
  awayHere: 'Here',
  awayMin: (n) => `${n} min`,
  leaveAt: (t) => `Leave at ${t}`,
  leaveNow: 'Time to head back',
  leaveHint: 'Worked out from the line right now. It moves when the line does.',
};

const hi = {
  waitingNow: 'अभी इंतज़ार में',
  expectedWait: 'अनुमानित इंतज़ार',
  whichLine: 'आप किसलिए आए हैं?',
  yourName: 'आपका नाम (वैकल्पिक)',
  namePlaceholder: 'ताकि स्टाफ़ आपको नाम से बुला सके',
  getToken: 'मेरा टोकन लें',
  gettingToken: 'टोकन बन रहा है',
  keepOpen: 'यह पेज खुला रखें या अलर्ट चालू करें। आपकी बारी आने पर यह बजेगा। आपका नाम सिर्फ़ स्टाफ़ को दिखता है।',
  intakeClosed: 'यह क्लिनिक अभी नए टोकन नहीं दे रहा है।',
  token: 'टोकन',
  youAreNext: 'अगली बारी आपकी है',
  ahead: (n) => `आपसे पहले ${n} लोग`,
  wait: (w) => `अनुमानित इंतज़ार: ${w}`,
  paused: 'यह लाइन अभी रुकी हुई है।',
  goTo: (c) => `अभी ${c} में जाएँ`,
  showToken: 'दरवाज़े पर यह टोकन दिखाएँ।',
  heldNote: 'बुलाए जाने पर आप मौजूद नहीं थे, इसलिए आपको लाइन में कुछ जगह पीछे रखा गया है।',
  priorityNote: 'प्राथमिकता टोकन',
  visitDone: 'मुलाक़ात पूरी हुई। अपना ख़याल रखें।',
  missed: 'आपको बुलाया गया था, पर आप नहीं आए',
  missedHelp: 'रिसेप्शन पर पूछें। वे आपको फिर से लाइन में जोड़ सकते हैं।',
  left: 'आपने लाइन छोड़ दी',
  movedTo: (line, token) => `अगला पड़ाव: ${line}। आपका नया टोकन ${token} है।`,
  alertsOn: 'अलर्ट चालू हैं। फ़ोन लॉक कर सकते हैं, बुलाए जाने पर यह वाइब्रेट करेगा।',
  alertsBlocked: 'इस ब्राउज़र में सूचनाएँ बंद हैं, इसलिए यह पेज खुला रखें।',
  turnOnAlerts: 'मेरी बारी आने पर बताएँ',
  cantWait: 'मैं और इंतज़ार नहीं कर सकता',
  leaveQ: (t) => `लाइन छोड़ें? टोकन ${t} रद्द हो जाएगा।`,
  leave: 'लाइन छोड़ें',
  stay: 'लाइन में रहें',
  nowServing: 'अभी काउंटर पर',
  free: 'ख़ाली',
  closed: 'बंद',
  newToken: 'नया टोकन लें',
  rateVisit: 'आज इंतज़ार कैसा रहा?',
  thanks: 'बताने के लिए धन्यवाद।',
  pushCalledTitle: (t) => `टोकन ${t}: आपकी बारी`,
  pushCalledBody: (c) => `कृपया ${c} में जाएँ।`,
  pushSoonTitle: 'आपकी बारी आने वाली है',
  pushSoonBody: 'आपसे पहले एक व्यक्ति है। कृपया प्रतीक्षा क्षेत्र में लौट आएँ।',
  pushRecallBody: (c) => `आपको फिर से ${c} में बुलाया जा रहा है।`,
  pushMovedTitle: (t) => `आपका नया टोकन ${t} है`,
  pushMovedBody: (line) => `कृपया ${line} के लिए प्रतीक्षा करें।`,
  announce: (spoken, counter) => `टोकन ${spoken}, कृपया ${counter} में जाएँ।`,
  digits: ['शून्य', 'एक', 'दो', 'तीन', 'चार', 'पाँच', 'छह', 'सात', 'आठ', 'नौ'],
  kioskTitle: 'टोकन लें',
  kioskPrinted: 'यह रहा आपका टोकन',
  kioskScan: 'अपनी जगह फ़ोन पर देखने के लिए पर्ची का कोड स्कैन करें।',
  next: 'अगले',
  scanToJoin: 'फ़ोन से लाइन में जुड़ने के लिए स्कैन करें',
  awayQ: 'आप कितनी दूर हैं?',
  awayHere: 'यहीं',
  awayMin: (n) => `${n} मिनट`,
  leaveAt: (t) => `निकलने का समय: ${t}`,
  leaveNow: 'अब वापस आइए',
  leaveHint: 'अभी की लाइन के हिसाब से। लाइन बदलने पर यह भी बदलेगा।',
};

const bn = {
  waitingNow: 'এখন অপেক্ষায়',
  expectedWait: 'আনুমানিক অপেক্ষা',
  whichLine: 'আপনি কী জন্য এসেছেন?',
  yourName: 'আপনার নাম (ঐচ্ছিক)',
  namePlaceholder: 'যাতে কর্মীরা নাম ধরে ডাকতে পারেন',
  getToken: 'আমার টোকেন নিন',
  gettingToken: 'টোকেন তৈরি হচ্ছে',
  keepOpen: 'এই পাতাটি খোলা রাখুন বা অ্যালার্ট চালু করুন। আপনার পালা এলে এটি বাজবে। আপনার নাম শুধু কর্মীরা দেখতে পান।',
  intakeClosed: 'এই ক্লিনিক এখন নতুন টোকেন দিচ্ছে না।',
  token: 'টোকেন',
  youAreNext: 'পরের পালা আপনার',
  ahead: (n) => `আপনার আগে ${n} জন`,
  wait: (w) => `আনুমানিক অপেক্ষা: ${w}`,
  paused: 'এই লাইন এখন বন্ধ আছে।',
  goTo: (c) => `এখনই ${c}-এ যান`,
  showToken: 'দরজায় এই টোকেনটি দেখান।',
  heldNote: 'ডাকার সময় আপনি ছিলেন না, তাই আপনাকে লাইনে কয়েক জায়গা পিছনে রাখা হয়েছে।',
  priorityNote: 'অগ্রাধিকার টোকেন',
  visitDone: 'দেখা শেষ হয়েছে। ভালো থাকবেন।',
  missed: 'আপনাকে ডাকা হয়েছিল, কিন্তু আপনি আসেননি',
  missedHelp: 'রিসেপশনে জিজ্ঞাসা করুন। তাঁরা আপনাকে আবার লাইনে যোগ করতে পারেন।',
  left: 'আপনি লাইন ছেড়ে দিয়েছেন',
  movedTo: (line, token) => `পরের ধাপ: ${line}। আপনার নতুন টোকেন ${token}।`,
  alertsOn: 'অ্যালার্ট চালু আছে। ফোন লক করতে পারেন, ডাকলে এটি কাঁপবে।',
  alertsBlocked: 'এই ব্রাউজারে বিজ্ঞপ্তি বন্ধ, তাই পাতাটি খোলা রাখুন।',
  turnOnAlerts: 'আমার পালা এলে জানান',
  cantWait: 'আমি আর অপেক্ষা করতে পারছি না',
  leaveQ: (t) => `লাইন ছাড়বেন? টোকেন ${t} বাতিল হয়ে যাবে।`,
  leave: 'লাইন ছাড়ুন',
  stay: 'লাইনে থাকুন',
  nowServing: 'এখন কাউন্টারে',
  free: 'খালি',
  closed: 'বন্ধ',
  newToken: 'নতুন টোকেন নিন',
  rateVisit: 'আজ অপেক্ষা কেমন ছিল?',
  thanks: 'জানানোর জন্য ধন্যবাদ।',
  pushCalledTitle: (t) => `টোকেন ${t}: আপনার পালা`,
  pushCalledBody: (c) => `অনুগ্রহ করে ${c}-এ যান।`,
  pushSoonTitle: 'আপনার পালা প্রায় এসে গেছে',
  pushSoonBody: 'আপনার আগে একজন আছেন। অনুগ্রহ করে অপেক্ষার জায়গায় ফিরে আসুন।',
  pushRecallBody: (c) => `আপনাকে আবার ${c}-এ ডাকা হচ্ছে।`,
  pushMovedTitle: (t) => `আপনার নতুন টোকেন ${t}`,
  pushMovedBody: (line) => `অনুগ্রহ করে ${line}-এর জন্য অপেক্ষা করুন।`,
  announce: (spoken, counter) => `টোকেন ${spoken}, অনুগ্রহ করে ${counter}-এ যান।`,
  digits: ['শূন্য', 'এক', 'দুই', 'তিন', 'চার', 'পাঁচ', 'ছয়', 'সাত', 'আট', 'নয়'],
  kioskTitle: 'টোকেন নিন',
  kioskPrinted: 'এই নিন আপনার টোকেন',
  kioskScan: 'ফোনে নিজের জায়গা দেখতে স্লিপের কোডটি স্ক্যান করুন।',
  next: 'পরবর্তী',
  scanToJoin: 'ফোন থেকে লাইনে যোগ দিতে স্ক্যান করুন',
  awayQ: 'আপনি কত দূরে আছেন?',
  awayHere: 'এখানেই',
  awayMin: (n) => `${n} মিনিট`,
  leaveAt: (t) => `বেরোনোর সময়: ${t}`,
  leaveNow: 'এবার ফিরে আসুন',
  leaveHint: 'এখনকার লাইন অনুযায়ী। লাইন বদলালে এটাও বদলাবে।',
};

const dictionaries = { en, hi, bn };

export function t(lang) {
  return dictionaries[lang] ?? en;
}

export const isLang = (code) => code in dictionaries;

/** "C007" read out the way counters announce it: "C, zero zero seven". */
export function spokenToken(label, lang = 'en') {
  const d = t(lang);
  const letters = label.replace(/[0-9]/g, '');
  const digits = label.replace(/[^0-9]/g, '');
  const said = digits.split('').map((x) => d.digits[Number(x)]).join(' ');
  return letters ? `${letters.split('').join(' ')}, ${said}` : said;
}

const WAIT_WORDS = {
  en: { paused: 'paused', underMin: 'under a minute', min: (m) => `about ${m} min`, hm: (h, m) => (m ? `about ${h} h ${m} min` : `about ${h} h`) },
  hi: { paused: 'रुका हुआ', underMin: 'एक मिनट से कम', min: (m) => `लगभग ${m} मिनट`, hm: (h, m) => (m ? `लगभग ${h} घंटे ${m} मिनट` : `लगभग ${h} घंटे`) },
  bn: { paused: 'বন্ধ', underMin: 'এক মিনিটের কম', min: (m) => `প্রায় ${m} মিনিট`, hm: (h, m) => (m ? `প্রায় ${h} ঘণ্টা ${m} মিনিট` : `প্রায় ${h} ঘণ্টা`) },
};

/** humanWait() in the patient's language. */
export function waitIn(seconds, lang = 'en') {
  const w = WAIT_WORDS[lang] ?? WAIT_WORDS.en;
  if (seconds == null) return w.paused;
  if (seconds < 60) return w.underMin;
  const mins = Math.round(seconds / 60);
  if (mins < 60) return w.min(mins);
  return w.hm(Math.floor(mins / 60), mins % 60);
}
