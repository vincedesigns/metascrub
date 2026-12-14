import React, { useState } from 'react';
import {
  ActivityIndicator, Alert, Image, Pressable, SafeAreaView, ScrollView,
  StyleSheet, Text, useColorScheme, View,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system/legacy';
import * as MediaLibrary from 'expo-media-library';
import * as Sharing from 'expo-sharing';
import { StatusBar } from 'expo-status-bar';
import {
  base64ToBytes, bytesToBase64, stripMetadata, StripReport, UnsupportedImageError,
} from './src/stripMetadata';

type Result = { sourceUri: string; cleanUri: string; report: StripReport };

const kb = (n: number) => (n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`);

export default function App() {
  const dark = useColorScheme() === 'dark';
  const c = dark ? DARK : LIGHT;
  const [busy, setBusy] = useState(false);
  const [keepIcc, setKeepIcc] = useState(true);
  const [res, setRes] = useState<Result | null>(null);

  async function pick() {
    try {
      const picked = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 1,
        exif: false,
      });
      if (picked.canceled) return;
      setBusy(true);
      const src = picked.assets[0].uri;
      const b64 = await FileSystem.readAsStringAsync(src, { encoding: FileSystem.EncodingType.Base64 });
      const { bytes, report } = stripMetadata(base64ToBytes(b64), { keepColorProfile: keepIcc });
      const ext = report.kind === 'jpeg' ? 'jpg' : report.kind;
      const out = `${FileSystem.cacheDirectory}clean-${Date.now()}.${ext}`;
      await FileSystem.writeAsStringAsync(out, bytesToBase64(bytes), { encoding: FileSystem.EncodingType.Base64 });
      setRes({ sourceUri: src, cleanUri: out, report });
    } catch (e) {
      const msg = e instanceof UnsupportedImageError
        ? 'This photo format is not supported. Use JPEG, PNG or WebP.'
        : 'Could not clean this photo.';
      Alert.alert('Not cleaned', msg);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!res) return;
    const perm = await MediaLibrary.requestPermissionsAsync(true);
    if (!perm.granted) return Alert.alert('Permission needed', 'Allow photo access to save the clean copy.');
    await MediaLibrary.saveToLibraryAsync(res.cleanUri);
    Alert.alert('Saved', 'The clean copy is in your photos.');
  }

  async function share() {
    if (!res) return;
    if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(res.cleanUri);
  }

  const r = res?.report;
  return (
    <SafeAreaView style={[s.root, { backgroundColor: c.bg }]}>
      <StatusBar style={dark ? 'light' : 'dark'} />
      <ScrollView contentContainerStyle={s.pad}>
        <Text style={[s.h1, { color: c.fg }]}>MetaScrub</Text>
        <Text style={[s.sub, { color: c.muted }]}>
          Remove location, camera details and AI labels from a photo before you share it. Everything happens on your phone.
        </Text>

        <Pressable style={[s.btn, { backgroundColor: c.accent }]} onPress={pick} disabled={busy}>
          {busy ? <ActivityIndicator color={c.accentFg} /> : <Text style={[s.btnText, { color: c.accentFg }]}>Choose a photo</Text>}
        </Pressable>

        <Pressable style={s.row} onPress={() => setKeepIcc(!keepIcc)} accessibilityRole="checkbox" accessibilityState={{ checked: keepIcc }}>
          <View style={[s.box, { borderColor: c.accent, backgroundColor: keepIcc ? c.accent : 'transparent' }]} />
          <Text style={[s.rowText, { color: c.fg }]}>Keep colour profile so colours look the same</Text>
        </Pressable>

        {res && r && (
          <View style={[s.card, { backgroundColor: c.card, borderColor: c.line }]}>
            <Image source={{ uri: res.cleanUri }} style={s.img} resizeMode="contain" />
            <Text style={[s.label, { color: c.muted }]}>REMOVED</Text>
            <Text style={[s.body, { color: c.fg }]}>
              {r.removed.length ? r.removed.join(', ') : 'Nothing to remove. This photo was already clean.'}
            </Text>
            {r.hadGps && <Text style={[s.warn, { color: c.warn }]}>GPS location was stored in this photo and is now gone.</Text>}
            <Text style={[s.meta, { color: c.muted }]}>
              {kb(r.bytesBefore)} → {kb(r.bytesAfter)} · pixels untouched
            </Text>
            <View style={s.actions}>
              <Pressable style={[s.btn2, { backgroundColor: c.accent }]} onPress={save}>
                <Text style={[s.btnText, { color: c.accentFg }]}>Save to Photos</Text>
              </Pressable>
              <Pressable style={[s.btn2, { borderColor: c.line, borderWidth: 1 }]} onPress={share}>
                <Text style={[s.btnText, { color: c.fg }]}>Share</Text>
              </Pressable>
            </View>
          </View>
        )}

        <Text style={[s.fine, { color: c.muted }]}>
          This removes tags stored in the file. It cannot remove invisible watermarks built into the pixels. Please don't use it to present AI-made images as real photos.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const LIGHT = { bg: '#f3f5f7', fg: '#14202b', muted: '#5b6b79', card: '#ffffff', line: '#d9e0e6', accent: '#e4572e', accentFg: '#ffffff', warn: '#b4540a' };
const DARK = { bg: '#0f1820', fg: '#e8eef3', muted: '#93a4b3', card: '#16222d', line: '#2a3a48', accent: '#ff7a52', accentFg: '#1a0d08', warn: '#f0a35e' };

const s = StyleSheet.create({
  root: { flex: 1 },
  pad: { padding: 20, gap: 16 },
  h1: { fontSize: 30, fontWeight: '700' },
  sub: { fontSize: 15, lineHeight: 22 },
  btn: { borderRadius: 10, paddingVertical: 14, alignItems: 'center' },
  btn2: { flex: 1, borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
  btnText: { fontSize: 16, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  box: { width: 20, height: 20, borderRadius: 5, borderWidth: 2 },
  rowText: { fontSize: 14, flex: 1 },
  card: { borderRadius: 12, borderWidth: 1, padding: 16, gap: 8 },
  img: { width: '100%', height: 280, borderRadius: 8 },
  label: { fontSize: 12, letterSpacing: 1, marginTop: 8 },
  body: { fontSize: 15 },
  warn: { fontSize: 14, fontWeight: '600' },
  meta: { fontSize: 13 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 8 },
  fine: { fontSize: 12, lineHeight: 18 },
});
