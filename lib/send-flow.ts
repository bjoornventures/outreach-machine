// The order behind Send today (4 Nov 2026). Adam: "So that I send ten videos. After I've sent ten videos, then I send all the follow-ups for that day.
// And then once those are done, then I send extra if I have time for that." One person at a time; the ten count across Swedish and English.
// Later the same evening: "just have everyone in order and don't change it … I want to be able to go back to the first one, Göran, and then go to
// Mattias, Gustav, and so on, because now they're just gone." So the list is FIXED for the day and nobody disappears from it: the people he has
// started on today stay first, in the order he started them, finished or not; then new people up to the ten; then the follow-ups; then the rest.
// Pure, so the page and tests/send-flow.test.ts agree.
import type { Item } from "../components/people/SendView";

export const VIDEOS_A_DAY = 10;

export type Stage = "videos" | "followups" | "extra" | "done";

export const keyOfItem = (i: Pick<Item, "id" | "step">) => `${i.id}:${i.step}`;

/** Where the person on the screen is now. Someone earlier in the list can leave it at any moment (they pressed the button, a reply marked on Looms); he stays on the same person. */
export const placeIn = (queue: Pick<Item, "id" | "step">[], key: string | null, idx: number): number => {
  const at = key ? queue.findIndex((i) => keyOfItem(i) === key) : -1;
  return at >= 0 ? at : idx;
};

/** The buttons he presses himself: an email the sender sends by itself (its own `auto`) is not his. */
export const byHand = (i: Pick<Item, "touches">) => i.touches.filter((t) => !t.auto);

/** Every button on the card is green: nothing left to press. */
export const allDone = (i: Item) => (i.loom ? byHand(i).some((t) => t.done) : byHand(i).every((t) => t.done));

/** A follow-up for the order: every round after the first, and a first message on a platform that opened later (catchUp: LinkedIn accepted after the round went out). */
export const isFollowup = (i: Pick<Item, "step" | "catchUp">) => i.step > 0 || !!i.catchUp;

/** Which of the three steps a card is in: the step box it lights and the one Back stays inside. */
export const stepOf = (i: Pick<Item, "id" | "step" | "catchUp">, extraKeys: Set<string>): Exclude<Stage, "done"> => (isFollowup(i) ? "followups" : extraKeys.has(keyOfItem(i)) ? "extra" : "videos");

/**
 * Back: the card before this one in the day's list, whatever step it is in. 9 Nov it stayed inside the step, and on 10 Nov that left him stuck: from the
 * first follow-up or the first extra video there was no way back to a video he had just sent to mark "couldn't send". The strip lights the step of the card
 * on the screen, so a step change is never hidden. -1 at the first card; past the end ("All done on this list"), the last person.
 */
export function backIn(queue: unknown[], idx: number, _extraKeys?: Set<string>): number {
  if (idx <= 0) return -1;
  if (idx >= queue.length) return queue.length - 1;
  return idx - 1;
}

/**
 * The cards he has pressed a button on today, before the server has said so (10 Nov 2026: the tenth card read as Extra the moment its first button
 * went green, because the count was already ten and the card still looked unstarted). A locally started card keeps its place in the ten.
 */
export function withLocalStarts<T extends Pick<Item, "id" | "step" | "startedAt">>(items: T[], started: Record<string, string>): T[] {
  return items.map((i) => (!i.startedAt && started[keyOfItem(i)] ? { ...i, startedAt: started[keyOfItem(i)] } : i));
}

export function queueFor(items: Item[], videosToday: number, leftOut: Set<string> = new Set(), later: string[] = []): { stage: Stage; queue: Item[]; videosLeft: number; newLeft: number; followupsLeft: number; extraLeft: number; extraKeys: Set<string> } {
  const open = items.filter((i) => !leftOut.has(keyOfItem(i)));
  // a first message he has started today keeps its place, in the order he started them (Göran, Mattias, …)
  const started = open.filter((i) => !isFollowup(i) && i.startedAt).sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
  // a clean clip before one with a warning on it, so the first ten go quickest
  const fresh = open.filter((i) => !isFollowup(i) && !i.startedAt).sort((a, b) => Number(!!a.clip_note) - Number(!!b.clip_note));
  // both kinds in one list (5 Nov 2026: "since I'm gonna send all the follow-ups at the same time anyway"): after the Loom first, they are the warm ones, then what is overdue.
  // A first message that is late on one platform (they accepted on LinkedIn after the round went out) is not a new video: it goes here, never in the ten
  const followups = open.filter(isFollowup).sort((a, b) => Number(!!b.loom) - Number(!!a.loom) || Number(b.overdue) - Number(a.overdue));
  const slots = Math.max(0, VIDEOS_A_DAY - Math.max(videosToday, started.length));
  const inOrder = [...started, ...fresh.slice(0, slots), ...followups, ...fresh.slice(slots)];
  // skipped for now goes last, in the order it was skipped
  const back = (i: Item) => later.indexOf(keyOfItem(i));
  const queue = [...inOrder.filter((i) => back(i) < 0), ...inOrder.filter((i) => back(i) >= 0).sort((a, b) => back(a) - back(b))];
  const videosLeft = Math.max(0, VIDEOS_A_DAY - videosToday);
  const followupsLeft = followups.filter((i) => !allDone(i)).length;
  const extraLeft = fresh.slice(slots).length;
  const stage: Stage = videosLeft && fresh.length ? "videos" : followupsLeft ? "followups" : extraLeft ? "extra" : "done";
  // which new people are past the ten, so a press on the Extra box knows where they start
  const extraKeys = new Set(fresh.slice(slots).map(keyOfItem));
  // new people on this list he hasn't started on: none left means the ten can't be filled from here, whatever the count says
  return { stage, queue, videosLeft, newLeft: fresh.length, followupsLeft, extraLeft, extraKeys };
}
