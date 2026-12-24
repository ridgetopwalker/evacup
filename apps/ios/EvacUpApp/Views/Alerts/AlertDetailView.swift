import SwiftUI
import EvacUpCore

struct AlertDetailView: View {
    @Environment(AppState.self) private var app
    @State private var why = false
    @State private var source = false
    @State private var query = ""
    // Search locally so typing an alert query never sends it to the feed.
    private var history: [StoredAlertRecord] {
        app.alertHistory.filter { item in
            (app.selectedArea == nil || item.areaId == app.selectedArea?.areaId) &&
                item.fetchedAt >= Date().addingTimeInterval(-30 * 86400) &&
                (query.isEmpty || [item.eventName, item.headline, item.alert.info.first?.description ?? ""]
                    .joined(separator: " ").localizedCaseInsensitiveContains(query))
        }
    }
    var body: some View {
        Page {
            BackHeader()
            PageTitle(text: app.currentAlert?.info.first?.event ?? (app.stale ? "Alert status unknown" : "No active official alert"), color: W.navy)
            if app.stale { Text("The alert feed is stale or unavailable. This is not an all-clear.").bold() }
            if let info = app.currentAlert?.info.first {
                if let headline = info.headline { Text(headline).font(.headline) }
                if let instruction = info.instruction { Text(instruction) }
                if let description = info.description { Text(description) }
            } else { Text(shakingNote) }
            WebRow(title: "Why", icon: "questionmark.circle", tone: W.why, expanded: why) { why.toggle() }
            if why {
                Text("EvacUp guidance").font(.headline)
                Text(app.currentDecision.reasons.isEmpty ? shakingNote : app.currentDecision.reasons.joined(separator: "\n"))
            }
            WebRow(title: "Source & time", icon: "clock", tone: W.source, expanded: source) { source.toggle() }
            if source {
                Text("National Weather Service")
                if let alert = app.currentAlert { Text("\(alert.sender) · Sent: \(alert.sent)") }
                Text(app.lastAlertRefresh.map { "Last checked " + $0.formatted() } ?? "Last update time unknown")
            }
            Link(destination: URL(string: "https://www.tsunami.gov/")!) {
                ActionLabel(title: "View official alert on tsunami.gov", outline: true)
            }
            NavyButton(title: app.isRefreshingAlerts ? "Refreshing…" : "Refresh") { Task { await app.refreshAlerts() } }
                .disabled(app.isRefreshingAlerts)
            Text("Past alerts (30 days)").font(.title3.bold())
            TextField("Search 30-day alert history", text: $query).textFieldStyle(.roundedBorder)
            if history.isEmpty { Text(query.isEmpty ? "No saved alerts in the past 30 days." : "No matching alerts.") }
            ForEach(history) { item in
                ExpandableRow(title: item.eventName, subtitle: item.headline) {
                    Text(item.alert.info.first?.description ?? item.headline)
                    Text("Sent: \(item.alert.sent) · \(item.alert.sender)").font(.caption)
                }
            }
        }
    }
}
