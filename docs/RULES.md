# Stay-or-go rules v1

The [rules table](../packages/core/src/rules/rules.v1.json) evaluates the first applicable row. Each output names the row and its citation ID. The caller supplies an official order that applies to the location and active alerts relevant to the location and hazard. It also supplies the tsunami source and any evacuation time window from authoritative information. The evaluator does not infer those facts from alert prose.

Official orders come first. Felt strong shaking in or near a coastal tsunami zone can trigger on-foot evacuation while alerts or pack data are stale or missing. Pass `hazard: "tsunami"` and the coastal zone classification for that scenario. The first actions protect the person during shaking and send them inland or to high ground once shaking stops. Other rows fall back to `NO_DATA` when either freshness input is stale or missing. `NO_DATA` is a prompt to follow officials.

A local warning inside the zone gives `GO_NOW` on foot. A distant warning with a positive, externally supplied time window gives `GO` inside the evacuation zone. For an outside-zone location with only a timed distant warning and fresh data, the table yields `NO_DATA` and directs the person to follow official instructions. A tsunami warning inside the zone still produces immediate action when source or timing is uncertain. A distant advisory uses `STAY` to indicate no general evacuation recommendation and explicitly directs the person away from beaches, harbors, and waterways. Any applicable order still takes precedence. A watch alone yields `NO_DATA` in this table.

Tornado warnings give shelter guidance. Evacuation decisions for flood carry `avoidWater: true`. Pass that flag into the router. Order rows always direct the person to follow officials. Live mode recognizes Actual alerts. Simulation uses Exercise and Test alerts.

## Citation register

**TO VERIFY** entries identify the guidance to compare against the original source before public release. The descriptions below are review targets. No verbatim quotations are included.

<a id="ready-tsunami"></a>
### ready-tsunami · FEMA Ready.gov tsunami guidance

**TO VERIFY** Evacuation orders, strong or long shaking, movement to high ground or inland, and following official instructions. [Ready.gov tsunami guidance](https://www.ready.gov/tsunamis)

<a id="dogami-tsunami"></a>
### dogami-tsunami · Oregon DOGAMI tsunami guidance

**TO VERIFY** Local tsunami natural warnings, protection during shaking, immediate on-foot evacuation afterward, and the distinction between local and distant tsunami zones. [Oregon DOGAMI tsunami information](https://www.oregon.gov/dogami/tsunami/Pages/default.aspx)

<a id="wgs-tsunami"></a>
### wgs-tsunami · Washington Geological Survey tsunami guidance

**TO VERIFY** Local and distant tsunami guidance, shore and waterway hazards during an advisory, and following evacuation instructions. The v1 change restricting `tsunami-distant-warning-timed` to inside-zone locations needs citation review, including the outside-zone `NO_DATA` outcome. The rule forwards the caller's time window. No generic distant-arrival time is encoded. [Washington DNR tsunami guidance](https://www.dnr.wa.gov/programs-and-services/geology/geologic-hazards/tsunamis)

<a id="ready-tornado"></a>
### ready-tornado · FEMA Ready.gov tornado guidance

**TO VERIFY** Shelter choices and instructions for a tornado warning. [Ready.gov tornado guidance](https://www.ready.gov/tornadoes)

<a id="ready-flood"></a>
### ready-flood · FEMA Ready.gov flood guidance

**TO VERIFY** Move away from rising water and keep walking and driving routes out of floodwater. [Ready.gov flood guidance](https://www.ready.gov/floods)

<a id="ready-evacuation"></a>
### ready-evacuation · FEMA Ready.gov evacuation guidance

**TO VERIFY** Follow applicable evacuation orders and use instructions from local officials. [Ready.gov evacuation guidance](https://www.ready.gov/evacuation)

<a id="ready-alerts"></a>
### ready-alerts · FEMA Ready.gov emergency alerts

**TO VERIFY** Use official alert channels and local instructions when app data is unavailable or inconclusive. [Ready.gov emergency alerts](https://www.ready.gov/alerts)
