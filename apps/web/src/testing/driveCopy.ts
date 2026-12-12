// GPS area copy table, with the December 5 Lawyer ruling applied.
export const driveCopy = {
  C47: "Test tools · test build only",
  C48: "Practice only",
  C49: "Simulate drive",
  C50: "Moves the demo location along roads",
  C51: "Start",
  C52: "Not available during an official alert.",
  C53: "Simulated drive",
  C54: "Paused",
  C55: "Stopped",
  // The progress formatter fills these distance placeholders and adjusts the unit suffix.
  C56: "{done} of {total} mi",
  C57: "Pause",
  C58: "Resume",
  C59: "Stop",
  C60: "Start again",
  C61: "Speed",
  // The speed control splits this approved line by unit and matches labels to preset order.
  C62: "15 mph · 30 mph · 55 mph (metric: 25 km/h · 50 km/h · 90 km/h)",
  C63: "Planned, on roads",
  C64: "Driven so far",
  C65: "Simulated drive stopped. Demo location is still on.",
  C66: "Simulated drive stopped. An official alert is active, so the demo location is off. Follow official instructions.",
} as const;
