/**
 * Words the page itself says, kept in 1 place for the same reason the test data is kept in 1 place: a
 * case that finds its target by class name keeps passing after the sentence it was checking stopped
 * existing. These are not test data, so they are not generated per run - they are the interface's
 * strings, and when one of them changes on purpose, this file is where the lane notices.
 */
export const COMPOSER_PLACEHOLDER = '輸入訊息，Enter 送出，Shift + Enter 換行';

/** The room page's composer is the shortest way to ask "am I looking at a room". */
export function presenceHeading(count: number): string {
  return `在場 ${String(count)} 人`;
}
