import { Platform } from 'react-native'

/**
 * The Android app speaks of plans and top-ups, and leaves prices and payment steps to
 * the checkout page (app/checkout.tsx), where every price is shown before
 * anyone pays. `android` is that wording; `other` is what the web and iPad say,
 * where buying happens on the same screen.
 */
export const ON_ANDROID = Platform.OS === 'android'
export const say = <T>(android: T, other: T): T => (ON_ANDROID ? android : other)
