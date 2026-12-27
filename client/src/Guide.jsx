// NextUp's guided demo and command palette (see Showcase.jsx for how they work).
import { useCallback, useMemo } from 'react';
import Showcase from './Showcase.jsx';
import { adminKeys, staffKeys } from './lib.js';

export const DEMO = 'sunrise-clinic';
const at = (path) => `/v/${DEMO}${path}`;

const STEPS = [
  { to: '/', target: '.floor', title: 'This clinic is running right now', body: 'Each queue is a painted line on the floor. The people on it are waiting, and they walk to a room when their number is called.' },
  { to: '/', target: '.take', title: 'Join from your phone', body: 'A patient scans a QR code and has a token in two taps, with no app and no account. Take one here and watch yourself join the line.' },
  { to: at('/staff'), target: '.counters', title: 'One button for the staff', body: 'The doctor presses "Done, call next". The patient’s phone rings, the board changes and the voice call goes out together.' },
  { to: at('/staff'), target: '.queue', title: 'Fair, with room for judgement', body: 'Seniors and emergencies can move up with the star. Someone who stepped out goes back three places instead of losing their turn.' },
  { to: at('/board'), target: '.board__grid', title: 'The TV in the waiting room', body: 'It shows who is where and reads each call aloud in English, Hindi or Bengali.' },
  { to: at('/plan'), target: '.plan-day', title: 'Try a change before you pay for it', body: 'The planner plays the busiest day of the coming week. Here it opens one more room, and you can see what that does to the wait.', act: () => document.querySelector('.plan-rooms .is-new') || document.querySelector('.plan-add')?.click() },
  { to: at('/plan'), target: '.need', title: 'Know which hours need another doctor', body: 'Set the longest wait you accept, and the week shows how many rooms that takes, hour by hour.' },
  { to: at('/analytics'), target: '.kpis', title: 'What the owner asks for on Monday', body: 'Waits, missed calls, ratings and busy hours for the last 90 days, with a CSV export.' },
  { to: '/', target: '.setup', title: 'Set up a real clinic in a minute', body: 'Name the lines and rooms. You get the board, the kiosk, the QR poster and the staff screens straight away.' },
];

export default function Guide() {
  const commands = useMemo(
    () => [
      { label: 'Home', group: 'Page', to: '/' },
      { label: 'Join the line as a patient', group: 'Demo', to: at(''), keywords: 'token phone qr' },
      { label: 'Counter screen', group: 'Demo', to: at('/staff'), keywords: 'staff doctor call next' },
      { label: 'Planner', group: 'Demo', to: at('/plan'), keywords: 'forecast what if rooms staffing simulate' },
      { label: 'Waiting room board', group: 'Demo', to: at('/board'), keywords: 'tv screen' },
      { label: 'Kiosk', group: 'Demo', to: at('/kiosk'), keywords: 'tablet print slip' },
      { label: 'Analytics', group: 'Demo', to: at('/analytics'), keywords: 'reports csv heat map' },
      { label: 'Settings', group: 'Demo', to: at('/admin'), keywords: 'admin lines keys' },
      { label: 'QR poster', group: 'Demo', to: at('/poster'), keywords: 'print' },
    ],
    [],
  );
  // The staff screens need a key; the demo clinic's are public and its settings are read-only.
  const prepare = useCallback(async () => {
    if (!staffKeys.get(DEMO)) staffKeys.set(DEMO, 'demo');
    if (!adminKeys.get(DEMO)) adminKeys.set(DEMO, 'demo-admin');
  }, []);
  return <Showcase steps={STEPS} commands={commands} onTourStart={prepare} />;
}
