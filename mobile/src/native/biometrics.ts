import * as LocalAuthentication from 'expo-local-authentication';

export type BiometricStatus = 'ready' | 'not-enrolled' | 'unsupported';

export async function biometricStatus(): Promise<BiometricStatus> {
  if (!(await LocalAuthentication.hasHardwareAsync())) return 'unsupported';
  return (await LocalAuthentication.isEnrolledAsync()) ? 'ready' : 'not-enrolled';
}

/**
 * Ask the OS to verify the user. The fingerprint or face never leaves the device and the app
 * never sees it: the OS only answers yes or no. Falls back to the device PIN if biometrics fail.
 */
export async function unlockWithBiometrics(): Promise<boolean> {
  const result = await LocalAuthentication.authenticateAsync({
    promptMessage: 'Unlock Quorum',
    cancelLabel: 'Cancel',
    disableDeviceFallback: false,
  });
  return result.success;
}
