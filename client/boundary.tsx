// Shows a screen's render error instead of a blank or unchanged screen, so a
// failure on one platform (e.g. an older iOS app) is visible and reportable.
import { Component, type ComponentType, type ReactNode } from "react";
import { ScrollView, Text, View } from "react-native";

interface State {
  error: Error | null;
}

class ScreenBoundary extends Component<{ name: string; children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown) {
    console.error(`Zipper screen ${this.props.name} failed`, error);
  }

  render() {
    const { error } = this.state;
    if (error === null) return this.props.children;
    return (
      <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
        <Text style={{ fontSize: 17, fontWeight: "600", color: "#b42318" }}>Zipper: this screen failed to open</Text>
        <Text selectable style={{ fontSize: 14 }}>
          {error.name}: {error.message}
        </Text>
        <View style={{ padding: 8, borderRadius: 6, backgroundColor: "rgba(127,127,127,0.12)" }}>
          <Text selectable style={{ fontSize: 11, fontFamily: "Menlo" }}>
            {(error.stack ?? "").split("\n").slice(0, 12).join("\n")}
          </Text>
        </View>
      </ScrollView>
    );
  }
}

/** Wrap a screen component so render errors are shown on screen. */
export function withBoundary<P extends object>(name: string, Screen: ComponentType<P>): ComponentType<P> {
  const Wrapped = (props: P) => (
    <ScreenBoundary name={name}>
      <Screen {...props} />
    </ScreenBoundary>
  );
  Wrapped.displayName = `Boundary(${name})`;
  return Wrapped;
}
