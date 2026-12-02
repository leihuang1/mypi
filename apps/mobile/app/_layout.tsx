import React from "react";
import { StatusBar } from "react-native";
import { Stack } from "expo-router";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AppStoreProvider } from "../src/store/app-store";
import { colors } from "../src/theme";

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <StatusBar barStyle="light-content" backgroundColor={colors.bg} />
      <AppStoreProvider>
        <Stack
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: colors.bg },
            animation: "slide_from_right",
          }}
        >
          <Stack.Screen name="index" />
          <Stack.Screen name="session/[id]" />
          <Stack.Screen name="session/index" options={{ animation: "none" }} />
          <Stack.Screen name="new" options={{ presentation: "modal", animation: "slide_from_bottom" }} />
          <Stack.Screen name="pair" options={{ presentation: "modal", animation: "slide_from_bottom" }} />
        </Stack>
      </AppStoreProvider>
    </SafeAreaProvider>
  );
}
