import React, { useMemo, useRef, useState } from 'react';
import {
  PanResponder,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import Svg, {
  Circle,
  Defs,
  Path,
  RadialGradient,
  Stop,
} from 'react-native-svg';
import LinearGradient from 'react-native-linear-gradient';
import { useTheme } from '../theme/ThemeProvider';
import { hsvToHex, withAlpha, type Hsv } from '../utils/color';

const WHEEL_SIZE = 168;
const WHEEL_RADIUS = WHEEL_SIZE / 2 - 1;
const WHEEL_CENTER = WHEEL_SIZE / 2;
const THUMB_SIZE = 18;
const SLIDER_HEIGHT = 30;
const SLIDER_TRACK_HEIGHT = 12;
const HUE_STEPS = 120;
const HUE_COLORS = [
  '#ff0000',
  '#ffff00',
  '#00ff00',
  '#00ffff',
  '#0000ff',
  '#ff00ff',
  '#ff0000',
];
const HUE_LOCATIONS = [0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6, 1];

interface Wedge {
  d: string;
  color: string;
}

function polar(angleDegrees: number, radius: number): [number, number] {
  const radians = (angleDegrees * Math.PI) / 180;
  return [
    WHEEL_CENTER + Math.cos(radians) * radius,
    WHEEL_CENTER + Math.sin(radians) * radius,
  ];
}

function buildWedges(): Wedge[] {
  const step = 360 / HUE_STEPS;
  const wedges: Wedge[] = [];
  for (let i = 0; i < HUE_STEPS; i++) {
    const hue = i * step;
    // A sliver of overlap hides antialiasing seams between neighbouring wedges.
    const [x0, y0] = polar(hue - step / 2 - 0.15, WHEEL_RADIUS);
    const [x1, y1] = polar(hue + step / 2 + 0.15, WHEEL_RADIUS);
    wedges.push({
      d: `M ${WHEEL_CENTER} ${WHEEL_CENTER} L ${x0.toFixed(2)} ${y0.toFixed(2)} A ${WHEEL_RADIUS} ${WHEEL_RADIUS} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)} Z`,
      color: hsvToHex(hue, 1, 1),
    });
  }
  return wedges;
}

function GradientSlider({
  label,
  value,
  colors,
  locations,
  thumbColor,
  onChange,
}: {
  label: string;
  value: number;
  colors: string[];
  locations?: number[];
  thumbColor: string;
  onChange: (value: number) => void;
}) {
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  // Screen x of the track's left edge, so moves outside it still clamp at 0/1.
  const originRef = useRef(0);
  const widthRef = useRef(0);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const responder = useMemo(() => {
    const update = (pageX: number) => {
      const trackWidth = widthRef.current;
      if (trackWidth <= 0) return;
      onChangeRef.current(Math.min(1, Math.max(0, (pageX - originRef.current) / trackWidth)));
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: e => {
        const { pageX, locationX } = e.nativeEvent;
        originRef.current = pageX - locationX;
        update(pageX);
      },
      onPanResponderMove: e => update(e.nativeEvent.pageX),
      // The sheet behind us drags down on moves; keep the gesture while picking.
      onPanResponderTerminationRequest: () => false,
    });
  }, []);

  const onLayout = (e: LayoutChangeEvent) => {
    const trackWidth = e.nativeEvent.layout.width;
    widthRef.current = trackWidth;
    setWidth(trackWidth);
  };

  const thumbLeft = width > 0 ? value * Math.max(0, width - THUMB_SIZE) : 0;

  return (
    <View style={styles.sliderRow}>
      <Text style={[styles.sliderLabel, { color: theme.colors.textMuted }]}>{label}</Text>
      <View
        {...responder.panHandlers}
        onLayout={onLayout}
        style={styles.sliderHit}
        accessibilityLabel={`${label} slider`}
      >
        <LinearGradient
          colors={colors}
          locations={locations}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          pointerEvents="none"
          style={styles.sliderTrack}
        />
        {width > 0 ? (
          <View
            pointerEvents="none"
            style={[
              styles.sliderThumb,
              {
                left: thumbLeft,
                backgroundColor: thumbColor,
                borderColor: theme.colors.text,
              },
            ]}
          />
        ) : null}
      </View>
    </View>
  );
}

/**
 * HSV colour picker: the wheel chooses hue (angle) and saturation (distance
 * from the centre), while the H, S and V sliders on the right give direct
 * control. The wheel stays at full brightness under a black veil so the cursor
 * keeps showing the true hue even when the picked colour is dark.
 */
export function ColorWheel({
  value,
  onChange,
}: {
  value: Hsv;
  onChange: (next: Hsv) => void;
}) {
  const theme = useTheme();
  const wedges = useMemo(buildWedges, []);
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const wheelOrigin = useRef({ x: 0, y: 0 });
  const wheelResponder = useMemo(() => {
    const update = (pageX: number, pageY: number) => {
      const x = pageX - wheelOrigin.current.x;
      const y = pageY - wheelOrigin.current.y;
      const dx = x - WHEEL_CENTER;
      const dy = y - WHEEL_CENTER;
      const saturation = Math.min(1, Math.sqrt(dx * dx + dy * dy) / WHEEL_RADIUS);
      let hue = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (hue < 0) hue += 360;
      onChangeRef.current({ ...valueRef.current, h: hue, s: saturation });
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: e => {
        const { pageX, pageY, locationX, locationY } = e.nativeEvent;
        wheelOrigin.current = { x: pageX - locationX, y: pageY - locationY };
        update(pageX, pageY);
      },
      onPanResponderMove: e => update(e.nativeEvent.pageX, e.nativeEvent.pageY),
      onPanResponderTerminationRequest: () => false,
    });
  }, []);

  // The wheel face never changes; only the brightness veil and cursor do.
  const wheelFace = useMemo(
    () => (
      <Svg
        width={WHEEL_SIZE}
        height={WHEEL_SIZE}
        viewBox={`0 0 ${WHEEL_SIZE} ${WHEEL_SIZE}`}
        pointerEvents="none"
      >
        <Defs>
          <RadialGradient id="sat-fade" cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor="#ffffff" stopOpacity="1" />
            <Stop offset="1" stopColor="#ffffff" stopOpacity="0" />
          </RadialGradient>
        </Defs>
        {wedges.map((wedge, index) => (
          <Path key={index} d={wedge.d} fill={wedge.color} />
        ))}
        <Circle
          cx={WHEEL_CENTER}
          cy={WHEEL_CENTER}
          r={WHEEL_RADIUS}
          fill="url(#sat-fade)"
        />
      </Svg>
    ),
    [wedges],
  );

  const radians = (value.h * Math.PI) / 180;
  const cursorRadius = value.s * WHEEL_RADIUS;
  const cursorLeft = WHEEL_CENTER + Math.cos(radians) * cursorRadius - THUMB_SIZE / 2;
  const cursorTop = WHEEL_CENTER + Math.sin(radians) * cursorRadius - THUMB_SIZE / 2;
  const selected = hsvToHex(value.h, value.s, value.v);

  const setChannel = (key: 'h' | 's' | 'v', channel: number) => {
    const next = { ...valueRef.current };
    if (key === 'h') next.h = channel * 360;
    else next[key] = channel;
    onChangeRef.current(next);
  };

  return (
    <View style={styles.container}>
      <View
        {...wheelResponder.panHandlers}
        style={styles.wheel}
        accessibilityLabel="Colour wheel"
      >
        {wheelFace}
        <View
          pointerEvents="none"
          style={[
            styles.veil,
            { backgroundColor: withAlpha('#000000', 1 - value.v) },
          ]}
        />
        <View
          pointerEvents="none"
          style={[
            styles.cursor,
            {
              left: cursorLeft,
              top: cursorTop,
              backgroundColor: selected,
              borderColor: theme.colors.text,
            },
          ]}
        />
      </View>

      <View style={styles.sliders}>
        <GradientSlider
          label="Hue"
          value={value.h / 360}
          colors={HUE_COLORS}
          locations={HUE_LOCATIONS}
          thumbColor={hsvToHex(value.h, 1, 1)}
          onChange={v => setChannel('h', v)}
        />
        <GradientSlider
          label="Sat"
          value={value.s}
          colors={[hsvToHex(value.h, 0, value.v), hsvToHex(value.h, 1, value.v)]}
          thumbColor={hsvToHex(value.h, value.s, value.v)}
          onChange={v => setChannel('s', v)}
        />
        <GradientSlider
          label="Val"
          value={value.v}
          colors={[hsvToHex(value.h, value.s, 0), hsvToHex(value.h, value.s, 1)]}
          thumbColor={hsvToHex(value.h, value.s, value.v)}
          onChange={v => setChannel('v', v)}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    width: '100%',
  },
  wheel: {
    width: WHEEL_SIZE,
    height: WHEEL_SIZE,
    borderRadius: WHEEL_SIZE / 2,
  },
  veil: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: WHEEL_SIZE / 2,
  },
  cursor: {
    position: 'absolute',
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: THUMB_SIZE / 2,
    borderWidth: 2,
  },
  sliders: {
    flex: 1,
    gap: 12,
  },
  sliderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  sliderLabel: {
    width: 28,
    fontSize: 11,
    fontWeight: '600',
  },
  sliderHit: {
    flex: 1,
    height: SLIDER_HEIGHT,
    justifyContent: 'center',
  },
  sliderTrack: {
    height: SLIDER_TRACK_HEIGHT,
    borderRadius: SLIDER_TRACK_HEIGHT / 2,
  },
  sliderThumb: {
    position: 'absolute',
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: THUMB_SIZE / 2,
    borderWidth: 2,
    top: (SLIDER_HEIGHT - THUMB_SIZE) / 2,
  },
});
