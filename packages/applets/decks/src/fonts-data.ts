// Wrangler's Data modules are ArrayBuffers; only the Worker loader in fonts.ts reaches this module.
import regular from "@expo-google-fonts/noto-sans-arabic/400Regular/NotoSansArabic_400Regular.ttf";
import bold from "@expo-google-fonts/noto-sans-arabic/700Bold/NotoSansArabic_700Bold.ttf";

const scriptFaceData: Readonly<Record<400 | 700, ArrayBuffer>> = { 400: regular, 700: bold };

export const readScriptFaceData = (weight: 400 | 700): ArrayBuffer => scriptFaceData[weight];
