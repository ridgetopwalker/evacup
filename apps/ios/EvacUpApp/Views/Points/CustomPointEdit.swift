import SwiftUI
import EvacUpCore

/// Small outlined "Edit" pill shown on a saved custom point's info (the Map point card and the
/// Points list). Sean (Dec 21, 2026) asked for a small Edit button instead of long-pressing the
/// point info to edit it. The pill looks small, but the tap area is at least 44x44 pt.
/// Official pack points never show it, because they cannot be changed.
struct SmallEditButton: View {
    let pointName: String
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Text("Edit")
                .font(.system(size: 14, weight: .bold))
                .foregroundStyle(W.navy)
                .padding(.horizontal, 12)
                .padding(.vertical, 5)
                .background(W.paper, in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(W.navy, lineWidth: 1.5))
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Edit \(pointName)")
        .accessibilityIdentifier("custom-point-edit")
    }
}

/// Edit sheet for one saved custom point: rename it, or remove it from this iPhone.
/// Only the name can change here; the saved location and its hazard-zone status stay as they were.
struct EditCustomPointSheet: View {
    @Environment(AppState.self) private var app
    @Environment(\.dismiss) private var dismiss
    /// Saved custom point id (without the "custom-" prefix).
    let customId: String
    let pointName: String
    @State private var name = ""
    @State private var confirmingRemove = false

    var body: some View {
        Page {
            PageTitle(text: confirmingRemove ? "Remove this point?" : "Edit point")
            if confirmingRemove {
                Text("Remove \"\(pointName)\" from this iPhone?")
                NavyButton(title: "Yes, remove") {
                    app.removeCustomPoint(customId: customId)
                    dismiss()
                }
                .accessibilityIdentifier("custom-point-remove-yes")
                OutlineNavyButton(title: "Back") { confirmingRemove = false }
            } else {
                Text("Point name").font(.headline)
                TextField("Point name", text: $name)
                    .textFieldStyle(.roundedBorder)
                    .accessibilityIdentifier("custom-point-edit-name")
                    .onChange(of: name) { if name.count > 80 { name = String(name.prefix(80)) } }
                Text("Saved only on this iPhone. Nothing is sent to a server.")
                NavyButton(title: "Save name") {
                    app.renameCustomPoint(customId: customId, name: name)
                    dismiss()
                }
                .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .accessibilityIdentifier("custom-point-save-name")
                Button("Remove point") { confirmingRemove = true }
                    .font(.headline)
                    .foregroundStyle(W.darkRed)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .accessibilityIdentifier("custom-point-remove")
                OutlineNavyButton(title: "Cancel") { dismiss() }
            }
        }
        .foregroundStyle(W.navy)
        .buttonStyle(.plain)
        .onAppear { name = pointName }
        .presentationDetents([.medium, .large])
    }
}

/// The custom point being edited, used to present the edit sheet.
struct EditingCustomPoint: Identifiable {
    let id: String
    let name: String
}
