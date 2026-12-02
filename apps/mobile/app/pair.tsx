import React, { useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CameraView, useCameraPermissions } from "expo-camera";
import {
  MyPiClient,
  normalizeBaseUrl,
  parsePairingInput,
} from "@mypi/shared";
import { useAppStore } from "../src/store/app-store";
import { colors, font, MONO_FONT, radius, space, touch } from "../src/theme";

export default function PairServerRoute() {
  const insets = useSafeAreaInsets();
  const { servers, activeServerId, saveServer, selectServer, deleteServer } = useAppStore();

  const [pairingInput, setPairingInput] = useState("");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [scannerOpen, setScannerOpen] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const scanLockedRef = useRef(false);

  const connectWithCandidates = async (
    urlsToTry: string[],
    cleanToken: string,
    preferredName: string,
  ) => {
    setTesting(true);
    setError(null);
    let lastErr: unknown = null;

    for (const candidate of urlsToTry) {
      const cleanUrl = normalizeBaseUrl(candidate);
      if (!cleanUrl) continue;
      try {
        const client = new MyPiClient({ baseUrl: cleanUrl, token: cleanToken });
        const device = await client.getDevice();
        setUrl(cleanUrl);
        setToken(cleanToken);
        await saveServer({
          name: preferredName.trim() || device.name || cleanUrl,
          url: cleanUrl,
          token: cleanToken,
        });
        setTesting(false);
        router.replace("/");
        return;
      } catch (err) {
        lastErr = err;
      }
    }

    setTesting(false);
    setError(
      `连接失败 (${urlsToTry.join(", ")}): ${
        lastErr instanceof Error ? lastErr.message : String(lastErr)
      }`,
    );
  };

  const handleApplyUri = (text: string, autoConnect = false) => {
    setPairingInput(text);
    const parsed = parsePairingInput(text);
    if (parsed) {
      setUrl(parsed.url);
      setToken(parsed.token);
      setName(parsed.name ?? "");
      setError(null);
      if (autoConnect) {
        const candidates = [
          parsed.url,
          ...(parsed.fallbackUrls ?? []),
          "http://127.0.0.1:4780",
        ].filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);
        void connectWithCandidates(candidates, parsed.token, parsed.name ?? "");
      }
    } else if (autoConnect) {
      setError("二维码格式无效，需要 mypi://connect?... 链接。");
    }
  };

  const handleOpenScanner = async () => {
    setError(null);
    if (!permission?.granted) {
      const res = await requestPermission();
      if (!res.granted) {
        setError("需要相机权限才能扫描终端二维码。");
        return;
      }
    }
    scanLockedRef.current = false;
    setScannerOpen(true);
  };

  const handleBarcodeScanned = ({ data }: { data: string }) => {
    if (scanLockedRef.current) return;
    scanLockedRef.current = true;
    setScannerOpen(false);
    handleApplyUri(data, true);
  };

  const handleTestAndSave = async () => {
    const cleanUrl = normalizeBaseUrl(url);
    const cleanToken = token.trim();
    if (!cleanUrl || !cleanToken) {
      setError("请填写服务器地址和 Bearer Token。");
      return;
    }
    await connectWithCandidates([cleanUrl], cleanToken, name);
  };

  const confirmDelete = (id: string, label: string) => {
    Alert.alert("移除服务器？", `将移除「${label}」的连接配置。`, [
      { text: "取消", style: "cancel" },
      {
        text: "移除",
        style: "destructive",
        onPress: () => {
          setError(null);
          void deleteServer(id).catch((err) => {
            setError(`移除服务器失败：${err instanceof Error ? err.message : String(err)}`);
          });
        },
      },
    ]);
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>服务器连接</Text>
        {servers.length > 0 && (
          <Pressable
            onPress={() => router.back()}
            style={({ pressed }) => [styles.doneBtn, pressed && styles.pressed]}
          >
            <Text style={styles.doneText}>完成</Text>
          </Pressable>
        )}
      </View>

      {error && (
        <View style={styles.errorBanner}>
          <Text style={styles.errorBannerText} numberOfLines={3}>
            {error}
          </Text>
          <Pressable onPress={() => setError(null)} hitSlop={8}>
            <Text style={styles.errorBannerDismiss}>×</Text>
          </Pressable>
        </View>
      )}

      <Modal
        visible={scannerOpen}
        animationType="slide"
        onRequestClose={() => setScannerOpen(false)}
      >
        <View style={styles.scannerRoot}>
          <View style={[styles.scannerHeader, { paddingTop: insets.top + 12 }]}>
            <Text style={styles.headerTitle}>扫描终端二维码</Text>
            <Pressable onPress={() => setScannerOpen(false)} style={styles.doneBtn}>
              <Text style={styles.doneText}>关闭</Text>
            </Pressable>
          </View>
          <CameraView
            style={{ flex: 1 }}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={handleBarcodeScanned}
          />
        </View>
      </Modal>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: Math.max(insets.bottom, 16) + 28 },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.subtitle}>
          在开发机运行 <Text style={styles.code}>npm run server:start</Text>，扫码或粘贴配对链接。
        </Text>

        {Platform.OS !== "web" && (
          <Pressable
            onPress={() => { void handleOpenScanner(); }}
            style={({ pressed }) => [styles.primaryBtn, pressed && styles.pressed]}
          >
            <Text style={styles.primaryBtnText}>扫描配对二维码</Text>
          </Pressable>
        )}

        <View style={styles.card}>
          <Text style={styles.label}>配对链接</Text>
          <TextInput
            value={pairingInput}
            onChangeText={(t) => handleApplyUri(t, false)}
            placeholder="粘贴 mypi://connect?..."
            placeholderTextColor={colors.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.input}
          />

          <Text style={[styles.label, { marginTop: 10 }]}>服务器地址</Text>
          <TextInput
            value={url}
            onChangeText={setUrl}
            placeholder="http://100.x.x.x:4780"
            placeholderTextColor={colors.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.input}
          />

          <Text style={[styles.label, { marginTop: 10 }]}>Bearer Token</Text>
          <TextInput
            value={token}
            onChangeText={setToken}
            placeholder="mypi_..."
            placeholderTextColor={colors.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            style={styles.input}
          />

          <Text style={[styles.label, { marginTop: 10 }]}>名称（可选）</Text>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder="默认使用 daemon 的 MYPI_NAME"
            placeholderTextColor={colors.textFaint}
            style={styles.input}
          />

          {error && <Text style={styles.errorText}>{error}</Text>}

          <Pressable
            onPress={() => { void handleTestAndSave(); }}
            disabled={testing}
            style={({ pressed }) => [
              styles.connectBtn,
              testing && styles.disabled,
              pressed && styles.pressed,
            ]}
          >
            {testing ? (
              <ActivityIndicator color={colors.bg} />
            ) : (
              <Text style={styles.connectBtnText}>测试并保存</Text>
            )}
          </Pressable>
        </View>

        {servers.length > 0 && (
          <View style={styles.savedSection}>
            <Text style={styles.sectionLabel}>已保存服务器</Text>
            {servers.map((srv) => {
              const active = srv.id === activeServerId;
              return (
                <View key={srv.id} style={styles.savedRow}>
                  <Pressable
                    onPress={() => {
                      void selectServer(srv.id).then(() => router.replace("/"));
                    }}
                    style={{ flex: 1, gap: 2 }}
                  >
                    <Text style={styles.savedTitle}>
                      {srv.name} {active ? "· 当前" : ""}
                    </Text>
                    <Text style={styles.savedUrl} numberOfLines={1}>
                      {srv.url}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => confirmDelete(srv.id, srv.name)}
                    hitSlop={8}
                    style={styles.removeBtn}
                  >
                    <Text style={styles.removeText}>移除</Text>
                  </Pressable>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space.lg,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  headerTitle: { color: colors.text, fontSize: font.title, fontWeight: "600" },
  doneBtn: { minHeight: 36, justifyContent: "center", paddingHorizontal: 4 },
  doneText: { color: colors.accentText, fontSize: font.body, fontWeight: "600" },
  scannerRoot: { flex: 1, backgroundColor: colors.bg },
  scannerHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space.lg,
    paddingBottom: 12,
  },
  content: { padding: space.lg, gap: 16 },
  subtitle: { color: colors.textMuted, fontSize: font.small, lineHeight: 20 },
  code: { fontFamily: MONO_FONT, color: colors.text },
  primaryBtn: {
    height: touch + 4,
    borderRadius: radius.md,
    backgroundColor: colors.text,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryBtnText: { color: colors.bg, fontSize: font.body, fontWeight: "600" },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: 16,
    gap: 6,
  },
  label: { color: colors.textMuted, fontSize: font.caption, fontWeight: "600" },
  input: {
    height: 44,
    backgroundColor: colors.surfaceSunken,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
    paddingHorizontal: 12,
    color: colors.text,
    fontSize: font.small,
    fontFamily: MONO_FONT,
  },
  errorText: { color: colors.dangerText, fontSize: font.caption, marginTop: 6 },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: space.lg,
    paddingVertical: 10,
    backgroundColor: colors.dangerSoft,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.dangerBorder,
  },
  errorBannerText: { color: colors.dangerText, fontSize: font.caption, flex: 1 },
  errorBannerDismiss: { color: colors.dangerText, fontSize: 18, paddingHorizontal: 4 },
  connectBtn: {
    marginTop: 12,
    height: touch,
    borderRadius: radius.sm,
    backgroundColor: colors.text,
    alignItems: "center",
    justifyContent: "center",
  },
  connectBtnText: { color: colors.bg, fontSize: font.small, fontWeight: "600" },
  savedSection: { gap: 8, marginTop: 6 },
  sectionLabel: { color: colors.textMuted, fontSize: font.caption, fontWeight: "600" },
  savedRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
  savedTitle: { color: colors.text, fontSize: font.small, fontWeight: "600" },
  savedUrl: { color: colors.textFaint, fontSize: font.micro, fontFamily: MONO_FONT },
  removeBtn: { paddingHorizontal: 8, paddingVertical: 6 },
  removeText: { color: colors.dangerText, fontSize: font.caption, fontWeight: "600" },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.7 },
});
