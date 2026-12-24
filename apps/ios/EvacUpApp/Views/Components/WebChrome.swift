import SwiftUI

enum WebColors {
    private static func rgb(_ hex: Int) -> Color {
        Color(red: Double(hex >> 16) / 255, green: Double((hex >> 8) & 255) / 255, blue: Double(hex & 255) / 255)
    }
    static let foam = rgb(0xF5F4F2), paper = Color.white, navy = rgb(0x0B2C4B), shadow = rgb(0x06182B)
    static let soft = rgb(0x3A5570), line = rgb(0xC9D4DC), brand = rgb(0x0B9AC6), zone = rgb(0xF5C518)
    static let maps = rgb(0x0A5E78), points = rgb(0x2F6B3C), source = rgb(0x3A5568), people = rgb(0x8A3D5C)
    static let why = rgb(0x4E3D8F), settings = rgb(0x0A5F62), red = rgb(0xFF5A4E), coral = rgb(0xFF8A73)
    static let darkRed = rgb(0xC1121F), safe = rgb(0xE5F0E4), hill = rgb(0x2C5034), pill = rgb(0xDCE8F2)
    static let alert = rgb(0xFBF3E0), ochre = rgb(0x7A4E00)
}

typealias W = WebColors
let testNote = "Test build. Not for real emergency use. Follow official instructions."
let shakingNote = "A strong earthquake is your tsunami warning. Don't wait for an alert."

extension View {
    func card(_ fill: Color = W.paper, border: Color = W.line) -> some View {
        padding(16).frame(maxWidth: .infinity, alignment: .leading)
            .background(fill, in: RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(border, lineWidth: 2))
    }
    func kicker() -> some View { font(.system(size: 14, weight: .heavy)).tracking(1) }
    func pill(_ color: Color = W.pill) -> some View {
        font(.system(size: 13, weight: .bold)).padding(8).foregroundStyle(W.navy).background(color, in: Capsule())
    }
}

struct Page<Content: View>: View {
    @ViewBuilder let content: () -> Content
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) { content() }
                .frame(maxWidth: .infinity, alignment: .leading).padding(16)
        }.scrollDismissesKeyboard(.interactively)
    }
}

struct TestBuildBanner: View {
    var body: some View {
        Text(testNote).font(.system(size: 14, weight: .bold)).multilineTextAlignment(.center)
            .padding(7).frame(maxWidth: .infinity).foregroundStyle(W.navy).background(W.zone)
    }
}

struct PracticeBanner: View {
    var body: some View {
        Text("PRACTICE — NOT A REAL ALERT").font(.system(size: 15, weight: .black))
            .padding(8).frame(maxWidth: .infinity).foregroundStyle(W.navy).background(W.zone)
    }
}

struct BrandHeader: View {
    var light = false
    var body: some View {
        HStack {
            Image("EvacUpLogo").resizable().frame(width: 44, height: 44).clipShape(RoundedRectangle(cornerRadius: 10))
            Text("EvacUp").font(.system(size: 26, weight: .heavy))
        }.foregroundStyle(light ? W.foam : W.navy)
    }
}

struct BackHeader: View {
    @Environment(AppState.self) private var app
    var title = ""
    var light = false
    var id = "header-back-button"
    var body: some View {
        HStack(spacing: 16) {
            Button { app.back() } label: { Label("Back", systemImage: "arrow.left").font(.system(size: 19, weight: .bold)) }
                .accessibilityIdentifier(id).frame(minHeight: 44).fixedSize()
            if !title.isEmpty { Text(title).font(.system(size: 24, weight: .heavy)) }
        }.foregroundStyle(light ? W.foam : W.navy)
    }
}

struct PageTitle: View {
    let text: String
    var color = W.hill
    var body: some View {
        Text(text).font(.system(size: 32, weight: .heavy)).foregroundStyle(color).accessibilityAddTraits(.isHeader)
    }
}

struct WebRow: View {
    let title: String
    var sub = ""
    let icon: String
    let tone: Color
    var id = ""
    var expanded: Bool?
    var toggle: Binding<Bool>?
    var action: (() -> Void)?
    var body: some View {
        if let action {
            Button(action: action) { row }.accessibilityIdentifier(id.isEmpty ? title : id)
        } else { row }
    }
    private var row: some View {
        HStack(spacing: 12) {
            Image(systemName: icon).font(.system(size: 28, weight: .bold)).frame(width: 60, height: 60)
                .background(.white.opacity(tone == W.zone ? 0.45 : 0.18), in: RoundedRectangle(cornerRadius: 14))
            VStack(alignment: .leading, spacing: 5) {
                Text(title).font(.system(size: 22, weight: .heavy))
                if !sub.isEmpty { Text(sub).font(.system(size: 16, weight: .semibold)) }
            }.fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
            if let toggle {
                Toggle(title, isOn: toggle).labelsHidden()
            } else if action != nil {
                Image(systemName: expanded == nil ? "chevron.right" : (expanded == true ? "chevron.up" : "chevron.down"))
                    .font(.system(size: 30, weight: .bold))
            }
        }.multilineTextAlignment(.leading).padding(14).frame(minHeight: 112)
            .foregroundStyle(tone == W.zone ? W.navy : W.paper).background(tone, in: RoundedRectangle(cornerRadius: 16))
    }
}

// Both button styles share the same full-width label and disabled treatment.
struct ActionLabel: View {
    @Environment(\.isEnabled) private var enabled
    let title: String
    var outline = false
    var fill = W.navy
    var body: some View {
        Text(title).font(.system(size: 20, weight: .heavy)).multilineTextAlignment(.center)
            .padding(.horizontal, 8).frame(maxWidth: .infinity, minHeight: outline ? 60 : 64)
            .foregroundStyle(outline ? W.navy : W.foam)
            .background(outline ? W.paper : fill, in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(outline ? W.navy : fill, lineWidth: 2))
            .opacity(enabled ? 1 : 0.5)
    }
}

struct NavyButton: View {
    let title: String
    var fill = W.navy
    let action: () -> Void
    var body: some View { Button(action: action) { ActionLabel(title: title, fill: fill) } }
}

struct OutlineNavyButton: View {
    let title: String
    let action: () -> Void
    var body: some View { Button(action: action) { ActionLabel(title: title, outline: true) } }
}

func goText(_ red: Color) -> Text { Text("GO ") + Text("NOW").foregroundColor(red) }

struct GoNowBigButton: View {
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            VStack {
                (Text("↑ ") + goText(W.darkRed)).font(.system(size: 40, weight: .black)).foregroundStyle(W.navy)
                Text("to high ground").font(.system(size: 18, weight: .bold)).foregroundStyle(W.hill)
            }.padding().frame(maxWidth: .infinity).background(W.foam, in: RoundedRectangle(cornerRadius: 18))
        }.accessibilityIdentifier("gonow-go-button")
    }
}

struct RadioOption: View {
    let title: String
    let selected: Bool
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Label(title, systemImage: selected ? "largecircle.fill.circle" : "circle")
                .font(.headline).card(selected ? W.pill : W.paper, border: selected ? W.navy : W.line)
        }.accessibilityAddTraits(selected ? .isSelected : [])
    }
}

struct PeopleRow: View {
    var body: some View {
        WebRow(title: "Grab family and friends", sub: "Don't pack — leave now", icon: "person.2.fill", tone: W.people)
    }
}
