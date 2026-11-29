// On-device receipt text (Android): ML Kit through Google Play Services, which keeps the model outside our APK.
import { requireOptionalNativeModule } from 'expo-modules-core';
const m = requireOptionalNativeModule<{ recognize(uri: string): Promise<string> }>('ReceiptOcr');
/** Text lines of a photo, top to bottom; null where the phone can't do it (web, iOS). */
export const readText = (uri: string) => (m ? m.recognize(uri) : Promise.resolve(null));
