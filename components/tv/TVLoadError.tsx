import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { Text } from "@/components/common/Text";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { TVGridRetry } from "./TVGridRetry";

/** The TV's LoadError, see components/common/LoadError. */
export function TVLoadError({
  onRetry,
  hasTVPreferredFocus,
}: {
  onRetry: () => void;
  /** For a pushed screen where Retry is all there is to focus. */
  hasTVPreferredFocus?: boolean;
}) {
  const { t } = useTranslation();
  const { body } = useScaledTVTypography();

  return (
    <View
      style={{ flexGrow: 1, alignItems: "center", justifyContent: "center" }}
    >
      <Text style={{ fontSize: body, color: "#737373", textAlign: "center" }}>
        {t("common.something_went_wrong")}
      </Text>
      <TVGridRetry
        onRetry={onRetry}
        hasTVPreferredFocus={hasTVPreferredFocus}
      />
    </View>
  );
}
