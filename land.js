// What the codes in the land data mean, and the camping rules for each agency.
// Features carry three properties (see data/fetch.py): agency, origin, place.
// The BLM tables are ported from the Rust version (rumbo/src/blm.rs).

export const AGENCIES = {
  BLM: { name: "Bureau of Land Management", short: "BLM land", color: "#ffcc00", line: "#996600" },
  USFS: { name: "U.S. Forest Service", short: "National forest", color: "#008000", line: "#004d00" },
  ODF: { name: "Oregon Dept. of Forestry", short: "State forest", color: "#cc99ff", line: "#7a3db8" }, // not blue: that's water
};

/** Agency code -> full name. Unknown codes pass through. */
export function agencyName(code) {
  return AGENCIES[code]?.name ?? code ?? "Unknown";
}

/** BLM FEDERAL_STATUS code -> how the land became federal. */
const FEDERAL_ORIGIN = {
  PD: "Original public domain",
  OC: "Revested Oregon & California Railroad lands",
  CB: "Revested Coos Bay Wagon Road lands",
  AQ: "Other land acquisitions",
  LWCF: "Acquired with the Land and Water Conservation Fund",
  LU: "Land Utilization Projects",
  HST: "Historic state lands",
  IAF: "Indian fee / trust lands",
  IAT: "Indian fee / trust lands",
  UND: "Undetermined ownership",
};

/** ODF land TYPE -> who owns it (ODF manages both). */
const ODF_ORIGIN = {
  BOF: "Board of Forestry land",
  "BOF (DLT)": "Board of Forestry land",
  CSL: "Common School Fund land",
};

/** ODF DISTRICT -> the state forest it mostly covers. */
const ODF_FOREST = {
  Astoria: "Clatsop State Forest",
  Tillamook: "Tillamook State Forest",
  "Forest Grove": "Tillamook State Forest",
  "North Cascade": "Santiam State Forest",
  "Klamath-Lake": "Klamath-Lake state forests (Sun Pass, Gilchrist)",
};

/** Origin code -> description, depending on agency. Unknown codes pass through. */
export function landOrigin(agency, code) {
  const table = agency === "ODF" ? ODF_ORIGIN : FEDERAL_ORIGIN;
  return table[code] ?? code ?? "Unknown";
}

/** Place name for display. ODF places are districts; turn them into forest names. */
export function placeName(agency, place) {
  if (!place) return "Unnamed";
  if (agency !== "ODF") return place;
  const forest = ODF_FOREST[place];
  return forest ? `${forest} (${place} district)` : `State forest land (${place} district)`;
}

// Each rule is a list of text pieces; a piece can be a link [text, href].
export const RULES = {
  BLM: {
    title: "Dispersed camping on BLM land",
    items: [
      ['Generally allowed unless posted "Closed to Camping."'],
      ["Official rules: ", ["BLM camping", "https://www.blm.gov/programs/recreation/camping"], " and ",
        ["43 CFR 8365", "https://www.ecfr.gov/current/title-43/subtitle-B/chapter-II/subchapter-H/part-8360/subpart-8365"], "."],
      ["Stay up to 14 days in any 28-day period, then move at least 25 miles."],
      ["At developed recreation sites, camp only in designated sites."],
      ["Check current ", ["fire restrictions", "https://www.blm.gov/orwafire"], " before you go."],
    ],
    caveat:
      "BLM land isn't always reachable by public road. It can be surrounded by private land, so confirm legal access before you go.",
  },
  USFS: {
    title: "Dispersed camping in a national forest",
    items: [
      ["Generally allowed outside developed campgrounds unless posted closed."],
      ["Official rules: ", ["36 CFR 261", "https://www.ecfr.gov/current/title-36/chapter-II/part-261"],
        " and each forest's page from the ", ["Pacific Northwest Region", "https://www.fs.usda.gov/r06/recreation"], "."],
      ["Stay limits are usually 14 days; the exact limit varies by forest."],
      ["Drive only on roads and trails shown on the forest's ",
        ["Motor Vehicle Use Map", "https://www.fs.usda.gov/visit/maps"], "."],
      ["Check current ", ["fire restrictions", "https://www.fs.usda.gov/r06"], " and the forest's alerts before you go."],
    ],
    caveat:
      "Rules differ from forest to forest. Check the ranger district for local closures and limits.",
  },
  ODF: {
    title: "Dispersed camping in a state forest",
    items: [
      ["Allowed year-round and free, unless an area is posted or ordered closed."],
      ["Official rules: ", ["ODF camping", "https://www.oregon.gov/odf/recreation/Pages/camp.aspx"], " and ",
        ["OAR 629-025", "https://secure.sos.state.or.us/oard/displayDivisionRules.action?selectedDivision=2830"], "."],
      ["Stay up to 14 days in any 35-day period, and no more than 42 days in a year."],
      ["Don't camp within 25 feet of a lake, river or stream."],
      ["No campfires at dispersed sites during regulated fire season. Check ",
        ["current restrictions", "https://gisapps.odf.oregon.gov/firerestrictions/PFR.html"], "."],
    ],
    // TODO(design): confirm from the Clatsop and Tillamook district pages.
    note: ["On Clatsop and Tillamook, dispersed camping may be limited to designated areas. Check the ",
      ["ODF camping page", "https://www.oregon.gov/odf/recreation/Pages/camp.aspx"], " before you go."],
    caveat:
      "Parts of some state forests are still closed after the 2020 fires. Check ODF for current closures.",
  },
};
