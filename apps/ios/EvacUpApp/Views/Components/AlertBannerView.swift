import SwiftUI
import EvacUpCore

// The warning action always starts routing. Alert details have a separate tap target.
struct WarningGoNowBar: View {
    @Environment(AppState.self) private var app
    var body: some View {
        Button { app.startAutoEvacuation() } label: {
            VStack {
                goText(W.coral).font(.title.bold())
                Text("Official Tsunami Warning · go to high ground").font(.subheadline.bold())
            }.padding(8).frame(maxWidth: .infinity).foregroundStyle(W.foam).background(W.navy)
        }
    }
}

struct OfficialAlertBanner: View {
    @Environment(AppState.self) private var app
    var body: some View {
        if let alert = app.currentAlert {
            Button { app.stack.append(.alertDetail) } label: {
                HStack {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(W.ochre)
                    VStack(alignment: .leading) {
                        Text(alert.info.first?.event ?? "Official alert").font(.headline)
                        Text(alert.sender + " · " + alert.sent).font(.subheadline)
                    }
                    Spacer()
                    Image(systemName: "chevron.right")
                }.foregroundStyle(W.navy).card(W.alert, border: W.ochre)
            }
        }
    }
}
