/** Renders the calibration report as Markdown tables for people to review. */
import { referenceName } from "./calibration.js";
import type { LngLat } from "@evacup/core";
import type { WalkTimeCalibrationReport } from "./calibration.js";

/** Escapes Markdown special characters so input text cannot break or style a table. */
function cell(value: string): string {
  return value.replace(/[\\|`*_~<>\[\]&]/g, "\\$&");
}

function number(value: number | undefined): string {
  return value === undefined ? "—" : value.toFixed(2);
}

function reachability(value: boolean | undefined): string {
  return value === undefined ? "—" : value ? "yes" : "no";
}

function pair(first: string, second: string): string {
  return first === second ? first : first + " / " + second;
}

function position(coordinates: LngLat): string {
  return coordinates.map((coordinate) => coordinate.toFixed(6)).join(", ");
}

export function formatWalkTimeCalibration(report: WalkTimeCalibrationReport): string {
  const reference = cell(referenceName(report.reference));
  const oracle = report.oracle;
  const lines = [
    "# Walk-time calibration", "", "**Local only.** For calibration and review.",
    "", reference + " (" + cell(report.reference.version) + ").",
  ];
  if (oracle) lines.push("Oracle " + cell(oracle.name ?? oracle.engine) + " (" + cell(oracle.version) + (oracle.synthetic ? ", synthetic" : "") + ").");
  if (report.pack) {
    const { packId, packVersion, builtAt } = report.pack;
    lines.push("Pack " + cell(packId) + (packVersion ? " (" + cell(packVersion) + ")" : "") + ", built " + cell(builtAt) + ".");
  }
  if (report.dogami) {
    const { license, licenseUrl, attribution, disclaimer } = report.dogami;
    lines.push("", license, ...(licenseUrl ? ["", licenseUrl] : []), "", attribution, "", disclaimer);
  }
  lines.push(
    "", "## Recommendation", "", cell(report.recommendation),
    "", "## Starts", "", "Seed " + report.seed + ". Coordinates are longitude, latitude.",
    "", "| Start | Coordinates |", "| --- | --- |",
    ...report.starts.map((start) => "| " + cell(start.id) + " | " + position(start.coordinates) + " |"),
    "", "Paired values show 1.12 / 1.22 m/s with the core grade factor. A single value applies to both paces. "
      + "Differences are EvacUp minus the comparison source. A dash means no observation or no comparable route. "
      + "The JSON report includes the full routed coordinates and snap distances.",
  );
  for (const scenario of report.scenarios) {
    lines.push(
      "", "## " + cell(scenario.id), "", scenario.closedEdgeCount + " directed edges closed.",
      "", "| Start | Routed destination | Distance (m) | ETA (s) |",
      "| --- | --- | ---: | ---: |",
    );
    for (const { startId, routes } of scenario.rows) {
      const describeRoute = (route: typeof routes.default) => route.status === "ok"
        ? [position(route.coordinates[route.coordinates.length - 1]), number(route.distanceM), number(route.etaSeconds)]
        : ["unreachable", "—", "—"];
      const baseline = describeRoute(routes.default);
      const comparison = describeRoute(routes.comparison);
      lines.push("| " + [cell(startId), ...baseline.map((value, i) => pair(value, comparison[i]))].join(" | ") + " |");
    }
    for (const source of ["reference", "oracle"] as const) {
      const data = scenario[source];
      if (!data) continue;
      const label = source === "reference" ? reference : "Oracle";
      const limit = data.timeLimitSeconds;
      lines.push(
        "", "### " + label, "",
        limit === undefined ? "Reachability measures whether a route exists." : "Reachability cutoff " + number(limit) + " s.",
        "", "| Start | Observed reach | EvacUp reach | Observed ETA (s) | ETA difference (s) | Distance difference (m) | End offset (m) |",
        "| --- | --- | --- | ---: | ---: | ---: | ---: |",
      );
      for (const row of scenario.rows) {
        const observed = row[source];
        const baseline = observed?.results.default;
        const comparison = observed?.results.comparison;
        lines.push("| " + [
          cell(row.startId), reachability(observed?.reachable),
          pair(reachability(baseline?.reachable), reachability(comparison?.reachable)), number(observed?.etaSeconds),
          pair(number(baseline?.etaDifferenceSeconds), number(comparison?.etaDifferenceSeconds)),
          pair(number(baseline?.distanceDifferenceM), number(comparison?.distanceDifferenceM)),
          pair(number(baseline?.destinationOffsetM), number(comparison?.destinationOffsetM)),
        ].join(" | ") + " |");
      }
      lines.push(
        "", "| Pace (m/s) | Reach agreement | False reachable | False unreachable | Paired ETAs | Mean ETA difference (s) | Mean absolute ETA difference (s) |",
        "| ---: | --- | ---: | ---: | ---: | ---: | ---: |",
      );
      for (const pace of ["default", "comparison"] as const) {
        const { reachability: reach, etaDifferenceSeconds: eta } = data.summary[pace];
        lines.push("| " + [
          number(report.flatSpeedsMps[pace]), reach.count ? reach.agreed + " / " + reach.count : "—",
          reach.falseReachable, reach.falseUnreachable, eta.count, "mean" in eta ? number(eta.mean) : "—",
          "meanAbsolute" in eta ? number(eta.meanAbsolute) : "—",
        ].join(" | ") + " |");
      }
    }
  }
  return lines.join("\n") + "\n";
}
