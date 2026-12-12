/**
 * License, attribution, and disclaimer text for every pack source.
 * Legal wording is reviewed separately (docs/DATA-LICENSES.md), so text here
 * should not be edited casually.
 *
 * Washington notice keys: the final Washington wording is not written yet, so
 * those notices ship as labeled "[TEST ONLY: ...]" placeholders (docs/PACK-BUILDER.md:
 * "pending release wording"). Each placeholder has a stable notice key, recorded in
 * the manifest and covered by the schema-2 signature (docs/DATA-LICENSES.md).
 */
import type { PackLicenseMetadata, SafePointKind } from "@evacup/core";
import type { InputArtifact } from "./inputs.js";

const odblUrl = "https://opendatacommons.org/licenses/odbl/1-0/";
const copyrightUrl = "https://www.openstreetmap.org/copyright";
export const lightSpriteLicense = "MIT AND Apache-2.0";
export const dogamiDisclaimer = "DOGAMI data is for informational purposes and may not have been prepared for or be suitable for legal, engineering, surveying, or site-specific purposes. DOGAMI reserves the right to update data without notification as new information becomes available. EvacUp is not an official emergency information source. Follow Wireless Emergency Alerts, sirens, and instructions from emergency officials. EvacUp is an independent project of RidgetopWalker LLC and is not affiliated with or endorsed by DOGAMI or the State of Oregon.";
const assemblyAreaLimits = "Assembly areas were determined for emergency planning and preparedness. There is no guarantee of safety at temporary assembly areas, and some are on private property where access may not be granted outside a disaster.";

// Stable notice keys (WA DNR = Washington State Department of Natural Resources;
// DS-22 is its assembly-area dataset).
const waDisclaimerKey = "wa.disclaimer.wadnr";
const waAssemblyLimitsKey = "wa.assemblyLimits.ds22";
const publishedLocalLimitsKey = "wa.assemblyLimits.published-local";
export const waZoneSemanticsKey = "wa.zoneSemantics.modeled-inundation";
export const publishedLocalAttributionKey = "published-local.attribution.default";

export const waNoticePlaceholders = {
  [waDisclaimerKey]: "[TEST ONLY: Washington source disclaimer]",
  [waAssemblyLimitsKey]: "[TEST ONLY: DS-22 L26 assembly area limits]",
  [publishedLocalLimitsKey]: "[TEST ONLY: published local assembly area limits]",
  [waZoneSemanticsKey]: "[TEST ONLY: modeled flooding label]",
  [publishedLocalAttributionKey]: "[TEST ONLY: published local assembly area attribution]",
} as const;

/** Includes Washington notices from all point datasets on the shared file. */
export function pointFileLicense(primary: PackLicenseMetadata, sources: readonly PackLicenseMetadata[]): PackLicenseMetadata {
  if (sources.length === 1 || !sources.some(({ disclaimerKey }) => disclaimerKey === waDisclaimerKey)) return primary;
  const keys = ([waAssemblyLimitsKey, publishedLocalLimitsKey] as const).filter((key) => sources.some((source) =>
    source.assemblyLimitsKey === key || source.assemblyLimitsKeys?.includes(key)));
  const disclaimer = [primary.disclaimerKey === waDisclaimerKey ? undefined : primary.disclaimer,
    waNoticePlaceholders[waDisclaimerKey], ...keys.map((key) => waNoticePlaceholders[key])].filter(Boolean).join(" ");
  return { ...primary, disclaimer, disclaimerKey: waDisclaimerKey,
    assemblyLimitsKey: keys.length === 1 ? keys[0] : undefined,
    assemblyLimitsKeys: keys.length > 1 ? keys : undefined };
}

// Reserved source ID for files the builder writes itself (inventory, attribution).
export const metadataId = "pack-metadata";
export const censusLicense = {
  license: "U.S. Government work, no copyright (17 U.S.C. 105)",
  attribution: "U.S. Census Bureau, 2024 Gazetteer and Cartographic Boundary Files.",
} satisfies PackLicenseMetadata;
export const gnisLicense = {
  license: censusLicense.license,
  attribution: "U.S. Geological Survey, Geographic Names Information System (GNIS)",
} satisfies PackLicenseMetadata;
export const metadataLicense = {
  license: "Apache-2.0",
  licenseUrl: "https://www.apache.org/licenses/LICENSE-2.0",
  attribution: "EvacUp, an independent project of RidgetopWalker LLC.",
  disclaimer: "EvacUp is not an official emergency information source. Follow Wireless Emergency Alerts, sirens, and instructions from emergency officials.",
} satisfies PackLicenseMetadata;

export const worldCoverId = "esa-worldcover";
export const worldCoverLicense = {
  license: "CC-BY-4.0",
  licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
  attribution: "Land cover: © ESA WorldCover project 2020/2021 / Contains modified Copernicus Sentinel data (2020/2021) processed by ESA WorldCover consortium. Licensed under CC BY 4.0: https://creativecommons.org/licenses/by/4.0/",
} satisfies PackLicenseMetadata;

// The repository's third-party notices file, copied into packs that ship fonts, sprites, or the style.
export const thirdPartyNoticesPath = "THIRD-PARTY-NOTICES";
export const thirdPartyNoticesSource = {
  id: "third-party-notices",
  dataset: "EvacUp third-party and sprite artwork notices",
  version: "1",
  license: "Apache-2.0 AND BSD-3-Clause AND MIT AND ODbL-1.0 AND OFL-1.1",
  attribution: "Copyright, attribution and license notices reproduced in THIRD-PARTY-NOTICES.",
};
export const protomapsStyleCredit = {
  id: "protomaps-style",
  dataset: "@protomaps/basemaps light style",
  license: "BSD-3-Clause",
  licenseUrl: "https://spdx.org/licenses/BSD-3-Clause.html",
  attribution: "Copyright 2019-2023 Protomaps LLC, Kelso Cartography",
};

// Default license URLs, so sources with these SPDX license IDs need not list one.
const standardLicenseUrls: ReadonlyMap<string, string> = new Map([
  ["Apache-2.0", metadataLicense.licenseUrl],
  ["CC-BY-4.0", worldCoverLicense.licenseUrl],
  ["ODbL-1.0", odblUrl],
  ["OFL-1.1", "https://openfontlicense.org/"],
  ["MIT", "https://spdx.org/licenses/MIT.html"],
]);

export function resolvedLicenseUrl({ license, licenseUrl }: Pick<PackLicenseMetadata, "license" | "licenseUrl">): string | undefined {
  return licenseUrl ?? standardLicenseUrls.get(license);
}

/** Copies only the license fields from a larger record. */
function licenseOf(entry: PackLicenseMetadata): PackLicenseMetadata {
  const { license, licenseUrl, attribution, offer, databaseType, disclaimer } = entry;
  return { license, licenseUrl, attribution, offer, databaseType, disclaimer };
}

/**
 * For DOGAMI OTGC-1 data, appends the source layer numbers named in the dataset
 * title (e.g. "layers 3 and 5") to the credit, unless the credit already names them.
 */
function dogamiAttribution({ dataset, attribution }: InputArtifact["source"]): string {
  if (!/\bOTGC[-_. ]?1\b/i.test(dataset) || /\blayers?\s+\d/i.test(attribution)) return attribution;
  const layers = new Set<number>();
  for (const [, list] of dataset.matchAll(/\blayers?\s+(\d+(?:(?:,\s*(?:and\s+)?|\s+and\s+|\s*[&/]\s*)\d+)*)/gi)) {
    for (const number of list.match(/\d+/g) ?? []) layers.add(Number(number));
  }
  if (!layers.size) return attribution;
  const layerList = new Intl.ListFormat("en").format([...layers].sort((a, b) => a - b).map(String));
  const credit = /[.!?]$/.test(attribution) ? attribution : attribution + ".";
  return `${credit} ${layers.size === 1 ? "Source layer" : "Source layers"} ${layerList}.`;
}

/** OSM data, or anything licensed ODbL-1.0, makes the output an ODbL derivative database. */
export function isOdblDerivative(input: InputArtifact): boolean {
  return input.origin === "osm" || input.source.license.toLowerCase() === "odbl-1.0";
}

/**
 * Builds the disclaimer for one source:
 * - the general DOGAMI disclaimer, or the Washington placeholder;
 * - the assembly-area limits text when DOGAMI O-13-19 data yields assembly areas;
 * - Washington DS-22 limits when DS-22 data yields assembly areas, and published
 *   local limits when Washington data yields published local assembly areas.
 * The notice keys used are recorded so the app can find the reviewed wording.
 */
function sourceNotices(input: InputArtifact, pointKinds?: ReadonlySet<SafePointKind>): Partial<PackLicenseMetadata> {
  const { disclaimerSet, id, dataset } = input.source;
  const disclaimerKey = disclaimerSet === "wadnr-wa" ? waDisclaimerKey : undefined;
  const general = disclaimerSet === "dogami-or" ? dogamiDisclaimer
    : disclaimerKey === undefined ? undefined : waNoticePlaceholders[disclaimerKey];
  const datasetIdentity = id + " " + dataset;
  const o1319 = /\bo[-_. ]?13[-_. ]?19\b/i.test(datasetIdentity);
  const ds22 = /\b(?:ds[-_. ]?22|digital data series 22|wadnr[-_. ]l26)\b/i.test(datasetIdentity);
  const assemblyArea = pointKinds?.has("assembly-area");
  const keys: (typeof waAssemblyLimitsKey | typeof publishedLocalLimitsKey)[] = [];
  if (assemblyArea && ds22) keys.push(waAssemblyLimitsKey);
  if (disclaimerSet === "wadnr-wa" && pointKinds?.has("published-local-assembly-area")) {
    keys.push(publishedLocalLimitsKey);
  }
  const disclaimer = [general, assemblyArea && o1319 ? assemblyAreaLimits : undefined,
    ...keys.map((key) => waNoticePlaceholders[key])].filter(Boolean).join(" ");
  if (!disclaimer) return {};
  return {
    disclaimer, disclaimerKey,
    assemblyLimitsKey: keys.length === 1 ? keys[0] : undefined,
    assemblyLimitsKeys: keys.length > 1 ? keys : undefined,
  };
}

/**
 * License metadata for one source's output file.
 * - Census and GNIS must match their fixed public-domain credit exactly.
 * - DOGAMI keeps its own license plus layer credit and disclaimers.
 * - ODbL sources get the OpenStreetMap credit (when `origin === "osm"`, otherwise
 *   their own attribution) and, when `outputPath` is given, an ODbL "offer": a
 *   statement of where the derived database can be downloaded. The routing graph
 *   credit also names the elevation source used for its node elevations.
 * - Other sources need a license URL (given, or a known SPDX default), except the
 *   bundled light sprite license ("MIT AND Apache-2.0").
 */
export function sourceLicense(
  input: InputArtifact, elevation: InputArtifact, offer: { packVersion: string; releaseUrl?: string }, outputPath?: string,
  pointKinds?: ReadonlySet<SafePointKind>,
): PackLicenseMetadata {
  if (input.origin === "census") {
    if (input.source.license !== censusLicense.license || input.source.attribution !== censusLicense.attribution) {
      throw new Error(input.path + " requires the Census license and attribution");
    }
    return censusLicense;
  }
  if (input.origin === "gnis") {
    if (input.source.license !== gnisLicense.license || input.source.attribution !== gnisLicense.attribution) {
      throw new Error(input.path + " requires the GNIS license and attribution");
    }
    return gnisLicense;
  }
  const notices = sourceNotices(input, pointKinds);
  if (input.source.disclaimerSet === "dogami-or") {
    return { ...licenseOf(input.source), attribution: dogamiAttribution(input.source), ...notices };
  }
  if (isOdblDerivative(input)) {
    const routing = outputPath === "graph.json";
    const subject = routing ? "Routing data" : "Map data";
    const osm = input.origin === "osm";
    const credit = osm
      ? subject + " © OpenStreetMap contributors, available under the Open Database License (ODbL) 1.0. "
        + copyrightUrl + " · " + odblUrl
      : input.source.attribution;
    const offerCredit = osm ? "OpenStreetMap-derived data" : "Data derived from " + input.source.dataset;
    const dem = routing ? " Node elevations from " + elevation.source.attribution : "";
    const availability = offer.releaseUrl
      ? `You can download this file and the build scripts and source-input details for pack version ${offer.packVersion} at ${offer.releaseUrl}.`
      : `Downloads for pack version ${offer.packVersion} are not yet published.`;
    return {
      license: "ODbL-1.0", licenseUrl: odblUrl, databaseType: "Derivative Database",
      attribution: credit + dem,
      offer: outputPath === undefined ? undefined
        : `${offerCredit} (\`${outputPath}\`)${osm ? " is © OpenStreetMap contributors and" : ""} is available under the Open Database License (ODbL) 1.0: ${odblUrl}. ${availability}`,
      ...notices,
    };
  }
  const license = licenseOf(input.source);
  const licenseUrl = resolvedLicenseUrl(license);
  if (!licenseUrl && license.license !== lightSpriteLicense) {
    throw new Error(input.path + " requires a licenseUrl for " + license.license);
  }
  return { ...license, licenseUrl, ...notices };
}
