import React from 'react';
import { Animated } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { SwipeTabs } from '../SwipeTabs';

jest.mock('react-native-reanimated', () => ({
  runOnJS: (fn: unknown) => fn,
  useSharedValue: (initial: number) => ({ value: initial }),
}));

const mockGesture: { onEnd?: (e: { translationX: number; velocityX: number }) => void } = {};

jest.mock('react-native-gesture-handler', () => {
  const chain = {
    activeOffsetX: () => chain,
    failOffsetY: () => chain,
    onEnd: (fn: (e: { translationX: number; velocityX: number }) => void) => {
      mockGesture.onEnd = fn;
      return chain;
    },
  };
  return {
    Gesture: { Pan: () => chain },
    GestureDetector: ({ children }: { children: unknown }) => children,
  };
});

function renderTabs(index: number) {
  return (
    <SwipeTabs index={index} count={2} onIndexChange={() => {}}>
      <React.Fragment />
    </SwipeTabs>
  );
}

function values(spy: jest.SpyInstance): number[] {
  return spy.mock.calls.map(call => call[0] as number);
}

describe('SwipeTabs tab transition', () => {
  let setValue: jest.SpyInstance;
  let timing: jest.SpyInstance;
  let parallel: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.restoreAllMocks();
    setValue = jest.spyOn(Animated.Value.prototype, 'setValue').mockImplementation(() => {});
    jest.spyOn(Animated.Value.prototype, 'stopAnimation').mockImplementation(() => {});
    timing = jest.spyOn(Animated, 'timing').mockImplementation(
      () => ({ start: () => {}, stop: () => {} }) as unknown as Animated.CompositeAnimation,
    );
    parallel = jest.spyOn(Animated, 'parallel').mockImplementation(
      () => ({ start: () => {}, stop: () => {} }) as unknown as Animated.CompositeAnimation,
    );
  });

  afterAll(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  test('a watchdog forces rest if the native animation never completes', () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderTabs(0));
    });
    act(() => {
      renderer.update(renderTabs(1));
    });
    act(() => {
      jest.advanceTimersByTime(300);
    });

    expect(values(setValue).slice(-2)).toEqual([0, 1]);
  });

  test('a switch starts a native settle animation back to rest', () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderTabs(0));
    });
    act(() => {
      renderer.update(renderTabs(1));
    });

    expect(values(setValue)).toEqual([20, 0.5]);
    expect(timing).toHaveBeenCalledTimes(2);
    expect(timing.mock.calls.map(call => (call[1] as Animated.TimingAnimationConfig).toValue)).toEqual([0, 1]);
    expect(
      timing.mock.calls.every(
        call => (call[1] as Animated.TimingAnimationConfig).useNativeDriver === true,
      ),
    ).toBe(true);
    expect(parallel).toHaveBeenCalledTimes(1);
  });

  test('an interrupted switch restores rest before applying the next one', () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderTabs(0));
    });
    act(() => {
      renderer.update(renderTabs(1));
    });
    act(() => {
      renderer.update(renderTabs(0));
    });

    expect(values(setValue)).toEqual([20, 0.5, 0, 1, -20, 0.5]);
    expect(timing).toHaveBeenCalledTimes(4);
  });

  test('unmount restores rest so no dimmed frame survives the tab', () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderTabs(0));
    });
    act(() => {
      renderer.update(renderTabs(1));
    });
    act(() => renderer.unmount());

    expect(values(setValue).slice(-2)).toEqual([0, 1]);
  });

  test('a swipe uses the current tab index from the shared value', () => {
    const onIndexChange = jest.fn();
    act(() => {
      TestRenderer.create(
        <SwipeTabs index={1} count={3} onIndexChange={onIndexChange}>
          <React.Fragment />
        </SwipeTabs>,
      );
    });

    act(() => mockGesture.onEnd?.({ translationX: -1000, velocityX: 0 }));
    expect(onIndexChange).toHaveBeenLastCalledWith(2);
    act(() => mockGesture.onEnd?.({ translationX: 1000, velocityX: 0 }));
    expect(onIndexChange).toHaveBeenLastCalledWith(0);
  });

  test('a rerender without a tab change writes no transition values', () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderTabs(0));
    });
    act(() => {
      renderer.update(renderTabs(0));
    });

    expect(values(setValue)).toEqual([]);
    expect(parallel).not.toHaveBeenCalled();
  });
});
