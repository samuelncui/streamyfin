import { useTranslation } from "react-i18next";
import { TVFocusGuideView } from "react-native";
import { Text } from "@/components/common/Text";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { TVButton } from "./TVButton";

export function TVGridRetry({
  onRetry,
  hasTVPreferredFocus,
}: {
  onRetry: () => void;
  hasTVPreferredFocus?: boolean;
}) {
  const { t } = useTranslation();
  const { body } = useScaledTVTypography();

  return (
    <TVFocusGuideView
      autoFocus
      style={{ alignItems: "center", paddingVertical: 12 }}
    >
      <TVButton
        variant='secondary'
        onPress={onRetry}
        hasTVPreferredFocus={hasTVPreferredFocus}
      >
        <Text style={{ color: "#FFFFFF", fontSize: body }}>
          {t("home.retry")}
        </Text>
      </TVButton>
    </TVFocusGuideView>
  );
}
