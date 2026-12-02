import React, { useEffect } from "react";
import { View } from "react-native";
import { router } from "expo-router";
import { colors } from "../src/theme";

export default function NotFoundRoute() {
  useEffect(() => {
    router.replace("/");
  }, []);
  return <View style={{ flex: 1, backgroundColor: colors.bg }} />;
}
