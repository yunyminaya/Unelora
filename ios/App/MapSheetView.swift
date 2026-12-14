import SwiftUI
import MapKit

struct MapSheetView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    let walking: Bool
    @State private var destination = ""
    @State private var failed = false
    @State private var position: MapCameraPosition = .userLocation(fallback: .automatic)

    var body: some View {
        NavigationStack {
            Map(position: $position) {
                UserAnnotation()
            }
            .mapControls {
                MapUserLocationButton()
                MapCompass()
            }
            .safeAreaInset(edge: .bottom) {
                VStack {
                    TextField("¿Adónde quieres ir?", text: $destination)
                        .textFieldStyle(.roundedBorder)
                    Button(walking ? "Ruta a pie en Mapas" : "Ruta en auto en Mapas") {
                        var parts = URLComponents(string: "https://maps.apple.com/")
                        parts?.queryItems = [
                            URLQueryItem(name: "daddr", value: destination.trimmingCharacters(in: .whitespacesAndNewlines)),
                            URLQueryItem(name: "dirflg", value: walking ? "w" : "d")
                        ]
                        if let url = parts?.url { openURL(url) { failed = !$0 } }
                    }
                    .disabled(destination.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    if failed { Text("No se pudo abrir Mapas.") }
                }
                .padding()
                .background(.regularMaterial)
            }
            .navigationTitle("Mapa")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Cerrar") { dismiss() }
                }
            }
        }
    }
}
