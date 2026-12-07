// Runs inside a page of the demo console (scripts/shots.mjs): what the page says, with everything that depends on
// the moment it was opened left out. The demo's history is counted back from now, so times, dates and the names of
// days differ from run to run; amounts, counts, names and wording do not.
(function () {
  var t = document.querySelector("main").innerText;
  var months = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec";
  var days = "Mon|Tue|Wed|Thu|Fri|Sat|Sun|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|today|yesterday|tomorrow";
  return t
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?(\s?[AP]M)?/gi, "<time>")
    .replace(new RegExp("\\b(" + months + ")[a-z]*\\.? \\d{1,2}(, \\d{4})?", "gi"), "<date>")   // any case: a card's heading is drawn in capitals
    .replace(new RegExp("\\b\\d{1,2} (" + months + ")[a-z]*\\.?( \\d{4})?", "gi"), "<date>")
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, "<date>")
    .replace(new RegExp("\\b(" + days + ")\\b", "gi"), "<day>")
    .replace(/\b\d{1,2}h\b/g, "<hour>")
    .replace(/(<date>|<day>),? <time>/g, "<time>")   // a time of an earlier day is written with its date; which side of midnight it falls on is not the page's doing
    .replace(/\s+/g, " ")
    .trim();
})()
