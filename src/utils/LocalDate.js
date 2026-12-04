// TrueGlide (v38): a stored date in local time, as on the watch
export function localDate(isoDate) {
  const date = new Date(isoDate);
  if(Number.isNaN(date.getTime())) {
    return isoDate;
  }

  return date.toLocaleString();
}
