// The URL hash holds several values side by side, e.g.
//   #map=12/43.0/-117.5&pin=43.0,-117.5&base=relief
// MapLibre owns "map"; these helpers read and write the others without
// touching it, and without adding browser history entries.

export function getHashParam(key) {
  return new URLSearchParams(location.hash.slice(1)).get(key);
}

export function setHashParam(key, value) {
  const params = new URLSearchParams(location.hash.slice(1));
  if (value == null) params.delete(key);
  else params.set(key, value);
  history.replaceState(history.state, "", "#" + decodeURIComponent(params.toString()));
}
