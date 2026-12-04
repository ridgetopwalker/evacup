import type { PackLicenseMetadata } from "@evacup/core";
import type { InputArtifact } from "./inputs.js";
import { licenseOf } from "./inputs.js";

const odblUrl = "https://opendatacommons.org/licenses/odbl/1-0/";
const copyrightUrl = "https://www.openstreetmap.org/copyright";
export const dogamiHold = "HOLD: pending DOGAMI written confirmation";
export const dogamiCredit = "Tsunami evacuation zones, assembly areas, evacuation routes and wave-arrival times: Oregon Department of Geology and Mineral Industries (DOGAMI), OTGC-1.0 (2022), O-13-19 (2013), O-15-02 (2015).";
export const dogamiDisclaimer = "DOGAMI data is for informational purposes and may not have been prepared for or be suitable for legal, engineering, surveying, or site-specific purposes. DOGAMI reserves the right to update data without notification as new information becomes available. Assembly areas were determined for emergency planning and preparedness. There is no guarantee of safety at temporary assembly areas, and some are on private property where access may not be granted outside a disaster. EvacUp is not an official emergency information source. Follow Wireless Emergency Alerts, sirens, and instructions from emergency officials. EvacUp is an independent project of RidgetopWalker LLC and is not affiliated with or endorsed by DOGAMI or the State of Oregon.";

export const metadataId = "pack-metadata";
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

const standardLicenseUrls: ReadonlyMap<string, string> = new Map([
  ["Apache-2.0", metadataLicense.licenseUrl],
  ["CC-BY-4.0", worldCoverLicense.licenseUrl],
  ["ODbL-1.0", odblUrl],
]);

export function sourceLicense(input: InputArtifact, elevation: InputArtifact, outputPath?: string): PackLicenseMetadata {
  if (input.dogami) {
    return {
      license: dogamiHold, licenseUrl: "https://www.oregon.gov/dogami/tsuclearinghouse/pages/faq-tsunami.aspx",
      attribution: dogamiCredit, disclaimer: dogamiDisclaimer,
    };
  }
  if (input.origin === "osm" || input.path === "ways.geojson" || input.path === "seaside-base.pmtiles") {
    const subject = input.path === "ways.geojson" ? "Routing data" : "Map data";
    const dem = input.path === "ways.geojson" ? " Node elevations from " + elevation.source.attribution : "";
    return {
      license: "ODbL-1.0", licenseUrl: odblUrl, databaseType: "Derivative Database",
      attribution: subject + " © OpenStreetMap contributors, available under the Open Database License (ODbL) 1.0. "
        + copyrightUrl + " · " + odblUrl + dem,
      offer: outputPath === undefined ? undefined
        : `OpenStreetMap-derived data (\`${outputPath}\`) is © OpenStreetMap contributors and is available under the Open Database License (ODbL) 1.0: ${odblUrl}. You can download this file and the build scripts and source-input details for pack version <packVersion> at <release URL>.`,
    };
  }
  const license = licenseOf(input.source);
  const licenseUrl = license.licenseUrl ?? standardLicenseUrls.get(license.license);
  if (!licenseUrl) throw new Error(input.path + " requires a licenseUrl for " + license.license);
  return { ...license, licenseUrl };
}
