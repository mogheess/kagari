import React, { useEffect, useRef } from 'react';
import { Animated, StyleSheet, useWindowDimensions, type ViewStyle } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS, useSharedValue } from 'react-native-reanimated';

interface SwipeTabsProps {
  /** Active tab index. */
  index: number;
  /** Total number of tabs. */
  count: number;
  /** Called with the next index when a horizontal swipe crosses the threshold. */
  onIndexChange: (index: number) => void;
  children: React.ReactNode;
  style?: ViewStyle;
}

const TRANSITION_MS = 200;
const START_OFFSET = 20;
const START_OPACITY = 0.5;

/**
 * Wraps tabbed content so a horizontal swipe moves to the adjacent tab, the way
 * Mihon's pager does. Vertical scrolling and inner horizontal rails keep working:
 * the pan only activates on a clear horizontal drag in a non-scrolling area and
 * yields to vertical movement. A light slide + fade plays when the tab changes.
 */
export function SwipeTabs({ index, count, onIndexChange, children, style }: SwipeTabsProps) {
  const { width } = useWindowDimensions();
  // Read from the pan worklet on the UI thread: a plain ref's `.current` can't
  // be accessed there and throws when the gesture fires.
  const indexSV = useSharedValue(index);
  const countSV = useSharedValue(count);
  const translateX = useRef(new Animated.Value(0)).current;
  const opacity = useRef(new Animated.Value(1)).current;
  const prev = useRef(index);

  useEffect(() => {
    indexSV.value = index;
  }, [index, indexSV]);
  useEffect(() => {
    countSV.value = count;
  }, [count, countSV]);

  // Core Animated on the native driver, not Reanimated: a tab switch mounts a
  // whole screen in the same commit, and Reanimated's final value can fail to
  // reach the view, leaving it stuck dimmed and shifted.
  useEffect(() => {
    const dir = index > prev.current ? 1 : index < prev.current ? -1 : 0;
    prev.current = index;
    if (dir === 0) return;
    translateX.stopAnimation();
    opacity.stopAnimation();
    translateX.setValue(dir * START_OFFSET);
    opacity.setValue(START_OPACITY);
    const settle = Animated.parallel([
      Animated.timing(translateX, { toValue: 0, duration: TRANSITION_MS, useNativeDriver: true }),
      Animated.timing(opacity, { toValue: 1, duration: TRANSITION_MS, useNativeDriver: true }),
    ]);
    settle.start();
    // The native driver owns the tween, so a teardown or a long background
    // pause can strand it mid-flight. Force rest even if no completion arrives.
    const watchdog = setTimeout(() => {
      translateX.setValue(0);
      opacity.setValue(1);
    }, TRANSITION_MS + 50);
    // An interrupted transition must never leave the dimmed/offset frame behind.
    return () => {
      clearTimeout(watchdog);
      settle.stop();
      translateX.stopAnimation();
      opacity.stopAnimation();
      translateX.setValue(0);
      opacity.setValue(1);
    };
  }, [index, opacity, translateX]);

  const pan = Gesture.Pan()
    .activeOffsetX([-24, 24])
    .failOffsetY([-18, 18])
    .onEnd(e => {
      'worklet';
      const far = Math.abs(e.translationX) > width * 0.2;
      const fast = Math.abs(e.velocityX) > 600;
      if (!far && !fast) return;
      const next = e.translationX < 0 ? indexSV.value + 1 : indexSV.value - 1;
      if (next < 0 || next > countSV.value - 1) return;
      runOnJS(onIndexChange)(next);
    });

  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={[styles.fill, style]}>
        <Animated.View style={[styles.fill, { transform: [{ translateX }], opacity }]}>
          {children}
        </Animated.View>
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
