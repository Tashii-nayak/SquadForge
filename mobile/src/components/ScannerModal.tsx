// Native QR scanner. Reads a team code (or join link) and hands the code back.
import { useEffect, useRef, useState } from 'react';
import { Modal, StyleSheet, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { SafeAreaView } from 'react-native-safe-area-context';
import { parseTeamCode } from '../bridge';
import { useTheme } from '../theme';
import { Banner, Body, Button, Heading } from './ui';

export function ScannerModal({ visible, onClose, onCode }: { visible: boolean; onClose: () => void; onCode: (teamCode: string) => void }) {
  const { colors } = useTheme();
  const [permission, requestPermission] = useCameraPermissions();
  const [invalid, setInvalid] = useState(false);
  const handled = useRef(false);

  useEffect(() => {
    if (!visible) return;
    handled.current = false;
    setInvalid(false);
    if (permission && !permission.granted && permission.canAskAgain) requestPermission();
  }, [visible, permission, requestPermission]);

  function onScanned({ data }: { data: string }) {
    if (handled.current) return; // the camera reports the same code many times per second
    const code = parseTeamCode(data);
    if (!code) {
      setInvalid(true);
      return;
    }
    handled.current = true;
    onCode(code);
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg, padding: 16, gap: 14 }}>
        <Heading>Scan a team QR</Heading>
        <Body muted>Point the camera at the code on a teammate's project page.</Body>
        <View style={{ flex: 1, borderWidth: 1, borderColor: colors.border, borderRadius: 12, overflow: 'hidden', backgroundColor: '#000000' }}>
          {permission?.granted ? (
            <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={onScanned} />
          ) : (
            <View style={{ flex: 1, justifyContent: 'center', padding: 20, gap: 12, backgroundColor: colors.surface }}>
              <Body>Camera access is needed to scan a code.</Body>
              <Button label="Allow camera" variant="primary" onPress={() => requestPermission()} />
            </View>
          )}
        </View>
        {invalid && <Banner tone="warn" text="That is not a Quorum team code. Try another." />}
        <Button label="Cancel" onPress={onClose} />
      </SafeAreaView>
    </Modal>
  );
}
