// Small React Native building blocks for the Zipper screens, styled from the
// host theme that each screen receives in its props.
import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import type { StyleProp, TextStyle, ViewStyle } from "react-native";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";

export type Theme = PluginHostProps["theme"];
export type Tone = "default" | "muted" | "success" | "warning" | "danger" | "accent";

const ThemeContext = createContext<Theme | null>(null);

export function ThemeProvider({ theme, children }: { theme: Theme; children: ReactNode }) {
  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>;
}

const FALLBACK: Theme = {
  colors: {
    surface0: "#ffffff",
    surface1: "#f6f6f6",
    surface2: "#ececec",
    border: "#d4d4d4",
    foreground: "#111111",
    foregroundMuted: "#666666",
    accent: "#2563eb",
    accentForeground: "#ffffff",
    statusSuccess: "#16a34a",
    statusWarning: "#d97706",
    statusDanger: "#dc2626",
  },
};

export function useTheme(): Theme {
  return useContext(ThemeContext) ?? FALLBACK;
}

export function toneColor(theme: Theme, tone: Tone): string {
  const c = theme.colors;
  switch (tone) {
    case "muted":
      return c.foregroundMuted;
    case "success":
      return c.statusSuccess;
    case "warning":
      return c.statusWarning;
    case "danger":
      return c.statusDanger;
    case "accent":
      return c.accent;
    default:
      return c.foreground;
  }
}

export const MONO = { fontFamily: "monospace" } as const;

// ---------------------------------------------------------------------------
// Text and layout
// ---------------------------------------------------------------------------

export function Txt({
  children,
  tone = "default",
  size = 14,
  bold,
  mono,
  style,
  numberOfLines,
  selectable,
}: {
  children: ReactNode;
  tone?: Tone;
  size?: number;
  bold?: boolean;
  mono?: boolean;
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
  selectable?: boolean;
}) {
  const theme = useTheme();
  return (
    <Text
      numberOfLines={numberOfLines}
      selectable={selectable}
      style={[
        { color: toneColor(theme, tone), fontSize: size, lineHeight: Math.round(size * 1.4) },
        bold ? { fontWeight: "600" } : null,
        mono ? MONO : null,
        style,
      ]}
    >
      {children}
    </Text>
  );
}

export function Row({ children, gap = 8, wrap, style }: { children: ReactNode; gap?: number; wrap?: boolean; style?: StyleProp<ViewStyle> }) {
  return <View style={[{ flexDirection: "row", alignItems: "center", gap }, wrap ? { flexWrap: "wrap" } : null, style]}>{children}</View>;
}

export function Stack({ children, gap = 8, style }: { children: ReactNode; gap?: number; style?: StyleProp<ViewStyle> }) {
  return <View style={[{ gap }, style]}>{children}</View>;
}

export function Card({ children, style, dashed }: { children: ReactNode; style?: StyleProp<ViewStyle>; dashed?: boolean }) {
  const theme = useTheme();
  return (
    <View
      style={[
        {
          borderWidth: StyleSheet.hairlineWidth * 2,
          borderColor: theme.colors.border,
          borderStyle: dashed ? "dashed" : "solid",
          backgroundColor: theme.colors.surface1,
          borderRadius: 8,
          padding: 12,
          gap: 8,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

export function Divider() {
  const theme = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth * 2, backgroundColor: theme.colors.border }} />;
}

/** Scrollable page body with a readable max width. */
export function Page({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={{ padding: 16, paddingBottom: 48 }}>
      <View style={{ width: "100%", maxWidth: 820, alignSelf: "center", gap: 16 }}>{children}</View>
    </ScrollView>
  );
}

export function SectionTitle({ children, trailing }: { children: ReactNode; trailing?: ReactNode }) {
  return (
    <Row style={{ justifyContent: "space-between" }}>
      <Txt size={16} bold>
        {children}
      </Txt>
      {trailing}
    </Row>
  );
}

export function Spinner({ size = "small" }: { size?: "small" | "large" }) {
  const theme = useTheme();
  return <ActivityIndicator size={size} color={theme.colors.foregroundMuted} />;
}

// ---------------------------------------------------------------------------
// Buttons and choices
// ---------------------------------------------------------------------------

export type ButtonVariant = "primary" | "outline" | "ghost" | "danger";

export function Btn({
  label,
  icon,
  onPress,
  variant = "outline",
  disabled,
  busy,
  small,
  accessibilityLabel,
}: {
  label?: string;
  icon?: string;
  onPress: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  busy?: boolean;
  small?: boolean;
  accessibilityLabel?: string;
}) {
  const theme = useTheme();
  const c = theme.colors;
  const fg = variant === "primary" ? c.accentForeground : variant === "danger" ? c.statusDanger : c.foreground;
  const off = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: Boolean(off), busy: Boolean(busy) }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [
        {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          paddingHorizontal: label ? (small ? 8 : 12) : small ? 6 : 8,
          minHeight: small ? 28 : 36,
          borderRadius: 6,
          borderWidth: variant === "ghost" ? 0 : 1,
          borderColor: variant === "primary" ? c.accent : variant === "danger" ? c.statusDanger : c.border,
          backgroundColor: variant === "primary" ? c.accent : pressed ? c.surface2 : "transparent",
          opacity: off ? 0.5 : pressed ? 0.8 : 1,
        },
      ]}
    >
      {busy ? <ActivityIndicator size="small" color={fg} /> : icon ? <Icon name={icon} size={small ? 14 : 16} color={fg} /> : null}
      {label ? (
        <Text style={{ color: fg, fontSize: small ? 12 : 14, fontWeight: variant === "primary" ? "600" : "500" }}>{label}</Text>
      ) : null}
    </Pressable>
  );
}

export function Chip({ label, selected, onPress, disabled }: { label: string; selected: boolean; onPress: () => void; disabled?: boolean }) {
  const theme = useTheme();
  const c = theme.colors;
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={{
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: selected ? c.foreground : c.border,
        backgroundColor: selected ? c.foreground : "transparent",
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text style={{ fontSize: 12, color: selected ? c.surface0 : c.foregroundMuted }}>{label}</Text>
    </Pressable>
  );
}

export function ChipGroup<T extends string | number>({
  options,
  value,
  onChange,
}: {
  options: readonly { value: T; label: string; disabled?: boolean }[];
  value: T | null;
  onChange: (value: T) => void;
}) {
  return (
    <Row gap={6} wrap>
      {options.map((option) => (
        <Chip key={String(option.value)} label={option.label} selected={option.value === value} disabled={option.disabled} onPress={() => onChange(option.value)} />
      ))}
    </Row>
  );
}

export function Check({
  checked,
  onChange,
  label,
  hint,
  radio,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  hint?: ReactNode;
  radio?: boolean;
  disabled?: boolean;
}) {
  const theme = useTheme();
  const c = theme.colors;
  return (
    <Pressable
      accessibilityRole={radio ? "radio" : "checkbox"}
      accessibilityState={{ checked, disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={() => onChange(radio ? true : !checked)}
      style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, opacity: disabled ? 0.5 : 1 }}
    >
      <View
        style={{
          marginTop: 2,
          width: 18,
          height: 18,
          borderRadius: radio ? 9 : 4,
          borderWidth: 1.5,
          borderColor: checked ? c.accent : c.border,
          backgroundColor: checked && !radio ? c.accent : "transparent",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {checked ? (
          radio ? (
            <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.accent }} />
          ) : (
            <Icon name="Check" size={12} color={c.accentForeground} />
          )
        ) : null}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        {typeof label === "string" ? <Txt>{label}</Txt> : label}
        {hint ? typeof hint === "string" ? <Txt size={12} tone="muted">{hint}</Txt> : hint : null}
      </View>
    </Pressable>
  );
}

export function Badge({ label, tone = "muted" }: { label: string; tone?: Tone }) {
  const theme = useTheme();
  const color = toneColor(theme, tone);
  return (
    <View style={{ borderWidth: 1, borderColor: tone === "muted" ? theme.colors.border : color, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1 }}>
      <Text style={{ fontSize: 11, color }}>{label}</Text>
    </View>
  );
}

export function Banner({ tone = "warning", children, action }: { tone?: Tone; children: ReactNode; action?: ReactNode }) {
  const theme = useTheme();
  const color = toneColor(theme, tone);
  return (
    <View style={{ borderWidth: 1, borderColor: color, borderRadius: 8, padding: 10, gap: 8, flexDirection: "row", alignItems: "center", flexWrap: "wrap" }}>
      <View style={{ flex: 1, minWidth: 200 }}>{typeof children === "string" ? <Txt style={{ color }}>{children}</Txt> : children}</View>
      {action}
    </View>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <Txt tone="danger" size={13}>
      {children}
    </Txt>
  );
}

export function Link({ label, onPress, tone = "accent", size = 13 }: { label: string; onPress: () => void; tone?: Tone; size?: number }) {
  return (
    <Pressable accessibilityRole="link" onPress={onPress}>
      <Txt tone={tone} size={size} style={{ textDecorationLine: "underline" }}>
        {label}
      </Txt>
    </Pressable>
  );
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

export function Input({
  value,
  onChangeText,
  placeholder,
  secure,
  multiline,
  mono,
  invalid,
  minHeight,
  keyboardType,
  style,
  accessibilityLabel,
  editable = true,
}: {
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  secure?: boolean;
  multiline?: boolean;
  mono?: boolean;
  invalid?: boolean;
  minHeight?: number;
  keyboardType?: "default" | "numeric" | "url";
  style?: StyleProp<TextStyle>;
  accessibilityLabel?: string;
  editable?: boolean;
}) {
  const theme = useTheme();
  const c = theme.colors;
  return (
    <TextInput
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={c.foregroundMuted}
      secureTextEntry={secure}
      multiline={multiline}
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete={secure ? "off" : undefined}
      keyboardType={keyboardType}
      editable={editable}
      accessibilityLabel={accessibilityLabel ?? placeholder}
      textAlignVertical={multiline ? "top" : "center"}
      style={[
        {
          borderWidth: 1,
          borderColor: invalid ? c.statusDanger : c.border,
          borderRadius: 6,
          paddingHorizontal: 10,
          paddingVertical: 8,
          color: c.foreground,
          backgroundColor: c.surface0,
          fontSize: 14,
          minHeight: multiline ? (minHeight ?? 96) : 38,
        },
        mono ? MONO : null,
        style,
      ]}
    />
  );
}

export function Field({ label, hint, info, children }: { label: string; hint?: ReactNode; info?: ReactNode; children: ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <Row gap={4}>
        <Txt bold>{label}</Txt>
        {info}
      </Row>
      {children}
      {hint ? typeof hint === "string" ? <Txt size={12} tone="muted">{hint}</Txt> : hint : null}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Pickers and dialogs
// ---------------------------------------------------------------------------

export interface PickerOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

/** A button showing the current choice; opens a searchable list in a modal. */
export function SelectButton({
  title,
  value,
  options,
  onChange,
  placeholder = "Choose…",
  searchable,
  disabled,
}: {
  title: string;
  value: string;
  options: readonly PickerOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  searchable?: boolean;
  disabled?: boolean;
}) {
  const theme = useTheme();
  const c = theme.colors;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const current = options.find((option) => option.value === value);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? options.filter((option) => `${option.label} ${option.value} ${option.description ?? ""}`.toLowerCase().includes(q)) : options;
    return list.slice(0, 300);
  }, [options, query]);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        disabled={disabled}
        onPress={() => {
          setQuery("");
          setOpen(true);
        }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          borderWidth: 1,
          borderColor: c.border,
          borderRadius: 6,
          paddingHorizontal: 10,
          minHeight: 38,
          backgroundColor: c.surface0,
          opacity: disabled ? 0.5 : 1,
        }}
      >
        <Text numberOfLines={1} style={{ flex: 1, color: current ? c.foreground : c.foregroundMuted, fontSize: 14 }}>
          {current?.label ?? (value || placeholder)}
        </Text>
        <Icon name="ChevronDown" size={14} color={c.foregroundMuted} />
      </Pressable>
      <Modal title={title} open={open} onOpenChange={setOpen}>
        <Modal.Content>
          {searchable ? <Input value={query} onChangeText={setQuery} placeholder="Search…" /> : null}
          <View style={{ gap: 2 }}>
            {shown.map((option) => {
              const selected = option.value === value;
              return (
                <Pressable
                  key={option.value}
                  accessibilityRole="button"
                  disabled={option.disabled}
                  onPress={() => {
                    onChange(option.value);
                    setOpen(false);
                  }}
                  style={({ pressed }) => ({
                    paddingVertical: 8,
                    paddingHorizontal: 8,
                    borderRadius: 6,
                    backgroundColor: selected ? c.surface2 : pressed ? c.surface1 : "transparent",
                    opacity: option.disabled ? 0.45 : 1,
                  })}
                >
                  <Txt bold={selected}>{option.label}</Txt>
                  {option.description ? (
                    <Txt size={12} tone="muted">
                      {option.description}
                    </Txt>
                  ) : null}
                </Pressable>
              );
            })}
            {shown.length === 0 ? <Txt tone="muted">Nothing matches.</Txt> : null}
          </View>
        </Modal.Content>
      </Modal>
    </>
  );
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
}

/** A modal yes/no question that works on every platform. Render `element` once. */
export function useConfirm(): { element: ReactNode; confirm: (options: ConfirmOptions) => Promise<boolean> } {
  const [pending, setPending] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const finish = useCallback((ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    setPending(null);
  }, []);
  const confirm = useCallback((options: ConfirmOptions) => {
    resolver.current?.(false);
    setPending(options);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);
  const element = (
    <Modal title={pending?.title ?? ""} open={pending !== null} onOpenChange={(open) => (open ? undefined : finish(false))}>
      <Modal.Content>
        <Txt>{pending?.message ?? ""}</Txt>
        <Row style={{ justifyContent: "flex-end" }}>
          <Btn label="Cancel" variant="ghost" onPress={() => finish(false)} />
          <Btn label={pending?.confirmLabel ?? "OK"} variant={pending?.danger ? "danger" : "primary"} onPress={() => finish(true)} />
        </Row>
      </Modal.Content>
    </Modal>
  );
  return { element, confirm };
}

/** Wraps screen content in the host theme. */
export function Themed({ theme, children }: { theme: Theme; children: ReactNode }) {
  return <ThemeProvider theme={theme}>{children}</ThemeProvider>;
}
