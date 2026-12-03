import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "uz.bordo.agenttracker",
  appName: "Bordo Agent GPS",
  webDir: "dist",
  server: {
    androidScheme: "https",
    cleartext: true,
  },
  plugins: {
    BackgroundGeolocation: {},
  },
  android: {
    allowMixedContent: true,
  },
};

export default config;
