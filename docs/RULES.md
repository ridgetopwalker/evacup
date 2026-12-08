# Stay-or-go rules v1

The rules table evaluates the first applicable row. Each output names the row and carries its source IDs in `citationIds`. The caller supplies any official order and active alerts that apply to the location and hazard. The caller also supplies the tsunami source and any evacuation time window from authoritative information. The evaluator uses those structured inputs. [Rules table](../packages/core/src/rules/rules.v1.json)

Official orders come first. Felt strong shaking in or near a coastal tsunami zone can trigger on-foot evacuation while alerts or pack data are stale or missing. Pass `hazard: "tsunami"` and the coastal zone classification for that scenario. The first actions protect the person during shaking and send them inland or to high ground once shaking stops. Other rows fall back to `NO_DATA` when either freshness input is stale or missing. `NO_DATA` is a prompt to follow officials.

Use `classifyTsunamiZoneLocation(point, zoneSet, nearDistanceM)` to derive `zoneStatus` from a pack's `loadZones()` result for a point within the pack coverage. Pass `null` for unavailable zone data or location. Prepared DOGAMI data maps L1-based “OPTIONAL - Outside Hazard Area” polygons to `outsideHazard: true`. A point in an overlapping local XXL1 evacuation zone classifies as `inside` regardless of polygon order.

A tsunami warning inside the zone gives `GO_NOW` on foot for local, distant, and unknown sources. For a distant warning with a positive, finite time window, the decision includes `timeWindowMinutes` and reports it in the first action alongside the instruction to leave now. Rules with `hasTimeWindow: true` can include `{timeWindowMinutes}` in the action text for `GO` or `GO_NOW`. A tsunami warning outside the zone gives `STAY` with no travel or shelter mode, and tells the person to stay where they are unless officials say otherwise. A warning with near or unknown zone status gives `NO_DATA` and directs the person to follow officials, even when a distant advisory also applies. This fallback avoids issuing advisory shelter guidance during a warning when the person is close to the boundary or their zone status is unknown. A distant advisory directs the person away from beaches, harbors, and waterways. A watch alone yields `NO_DATA`. [Ready.gov tsunami guidance](#ready-tsunami) · [Washington Geological Survey tsunami guidance](#wgs-tsunami)

Tornado warnings give shelter guidance. Live mode recognizes Actual alerts. Simulation uses Exercise and Test alerts.

## Flash-flood warning

For a low-lying location, the rule gives `GO_NOW` on foot to higher ground and tells the person to avoid floodwater. Flood evacuation decisions carry `avoidWater: true`. Pass that flag to the router. If the assessment finds no low-lying indicators, the rule gives `STAY` with shelter mode and the instruction “Move to higher ground or a higher floor. Do not walk or drive through floodwater.” Official orders and the stale or missing data rule retain priority. [Ready.gov flood guidance](#ready-flood)

With GPS, pass the location and `floodPack` from the offline pack. The following proposed EvacUp thresholds make any one of these observations sufficient to treat the location as low-lying.

- It is inside a mapped `hazard: "flood"` polygon, including its boundary. Polygons marked `outsideHazard` do not count.
- It is within 100 m of a mapped waterway line. The buffer accounts for proximity to the channel, including points between line vertices.
- The closest routing node is within 75 m and at least 5 m lower than the highest sampled routing node within 500 m of GPS. The 75 m limit keeps the elevation proxy local, and the 500 m radius and 5 m difference look for nearby relief. The comparison requires two distinct sampled positions.

The shelter result requires flood-zone coverage, waterway coverage, a usable elevation comparison, and pack coverage extending at least 500 m toward each side of the pack bounds. For flood-zone coverage, supply a layer containing only flood zones or an empty layer from a source covering the area. A present, empty waterway layer can likewise represent a covered area with no mapped waterways. When the available evidence is insufficient, the rule treats the GPS location as low-lying and explains the coverage gap in its reasons. These thresholds are proposals for local assessment and have yet to be calibrated against real flood data.

Without GPS, ask “Are you in a low-lying area or near a creek or river?” Pass `lowLyingAnswer: "yes"` for the low-lying action or `"no"` for the shelter guidance. An unanswered prompt defaults to low-lying.

## Citation register

The register records the sources checked on 2026-12-04 PT and the passages that inform the rules.

<a id="ready-tsunami"></a>
### ready-tsunami · FEMA Ready.gov tsunami guidance

FEMA Ready.gov, *Tsunamis*. Checked 2026-12-04 PT. Page last updated 2026-05-11. The guidance calls for immediate movement to high ground or inland when a warning applies inside the hazard zone and advises people outside the zone to stay put unless officials direct otherwise. It also supports the fallback when EvacUp cannot advise. “Listen to emergency information and alerts. Always follow the instructions from local emergency managers.” [Ready.gov tsunami guidance](https://www.ready.gov/tsunamis)

<a id="dogami-tsunami"></a>
### dogami-tsunami · Oregon DOGAMI tsunami guidance

Oregon DOGAMI, *Tsunami FAQs* and *Steps for Residents*. Checked 2026-12-04 PT. Protect yourself when shaking makes standing difficult, then move immediately to high ground or inland without waiting for a warning. The resident steps distinguish the local and distant evacuation zones. “After the shaking stops, immediately move to high ground or inland.” [Oregon Tsunami Clearinghouse FAQs](https://www.oregon.gov/dogami/tsuclearinghouse/pages/faq-tsunami.aspx) · [Steps for Residents](https://www.oregon.gov/dogami/tsuclearinghouse/pages/steps-residents.aspx)

<a id="wgs-tsunami"></a>
### wgs-tsunami · Washington Geological Survey tsunami guidance

Washington DNR and Washington Geological Survey, *Tsunamis*. Checked 2026-12-04 PT. Both distant and local warnings call for immediate evacuation from the affected coastal area. Advisories call for avoiding the shore and low areas that may flood. On a warning, “immediately evacuate to high ground or inland”. [Washington DNR tsunami guidance](https://www.dnr.wa.gov/programs-and-services/geology/geologic-hazards/tsunamis)

<a id="ready-tornado"></a>
### ready-tornado · FEMA Ready.gov tornado guidance

FEMA Ready.gov, *Tornadoes*. Checked 2026-12-04 PT. Page last updated 2026-06-02. Use a safe room, storm shelter, or the lowest-level interior room of a sturdy building and follow local officials. “Go to a public shelter if you can't stay at home.” [Ready.gov tornado guidance](https://www.ready.gov/tornadoes)

<a id="ready-flood"></a>
### ready-flood · FEMA Ready.gov flood guidance

FEMA Ready.gov, *Floods*. Checked 2026-12-04 PT. The appropriate action depends on the flooding and may include evacuation when directed, moving up, or staying where you are. “Move to higher ground or a higher floor.” “Do not walk, swim or drive through flood waters.” [Ready.gov flood guidance](https://www.ready.gov/floods)

<a id="ready-evacuation"></a>
### ready-evacuation · FEMA Ready.gov evacuation guidance

FEMA Ready.gov, *Evacuation*. Checked 2026-12-04 PT. Page last updated 2026-03-20. Follow local evacuation instructions and use the recommended route. “Follow recommended evacuation routes.” [Ready.gov evacuation guidance](https://www.ready.gov/evacuation)

<a id="ready-alerts"></a>
### ready-alerts · FEMA Ready.gov emergency alerts

FEMA Ready.gov, *Emergency Alerts*. Checked 2026-12-04 PT. Page last updated 2026-05-27. The page identifies official channels such as Wireless Emergency Alerts and NOAA Weather Radio. “When emergencies strike, public safety officials use timely and reliable systems to alert you.” The separate Ready.gov tsunami passage supports following emergency managers when app information is unavailable or inconclusive. [Ready.gov emergency alerts](https://www.ready.gov/alerts) · [Ready.gov tsunami guidance](#ready-tsunami)
