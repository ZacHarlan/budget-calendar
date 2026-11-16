/** Leaves the app for another site (Google's consent screen). Its own module so tests can stand in for it. */
export function leaveAppFor(url: string): void {
  window.location.assign(url);
}
