// On-device receipt text: ML Kit through Google Play Services on Android, Apple Vision on iOS; neither adds a model to the app.
import { requireOptionalNativeModule } from 'expo-modules-core';
const m = requireOptionalNativeModule<{ recognize(uri: string): Promise<string> }>('ReceiptOcr');
/** Text lines of a photo, top to bottom; null where the phone can't do it (web). */
export const readText = (uri: string) => (m ? m.recognize(uri) : Promise.resolve(null));
