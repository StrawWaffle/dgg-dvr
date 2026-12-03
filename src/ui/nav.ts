// Going to another page of the site. Every view goes through here, so how a page change happens
// (a load, for now) is decided in one place.
export function go(url: string): void {
  location.href = url;
}
