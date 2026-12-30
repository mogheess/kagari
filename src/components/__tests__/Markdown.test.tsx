jest.mock('../../theme/ThemeProvider', () => {
  const tokens = require('../../theme/tokens');
  return {
    useTheme: () => ({
      scheme: 'dark',
      colors: tokens.palettes.dark,
      spacing: tokens.spacing,
      radius: tokens.radius,
      elevation: tokens.elevation,
      typography: tokens.typography,
      motion: tokens.motion,
    }),
  };
});

import React from 'react';
import { Linking } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { Markdown } from '../Markdown';

describe('Markdown', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('renders common block and inline markdown without throwing', () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <Markdown
          text={'## Title\n\n**Bold** and `code`\n\n- item\n\n[link](https://example.test)'}
          numberOfLines={3}
        />,
      );
    });
    expect(renderer.toJSON()).not.toBeNull();
    expect(
      renderer.root.findAll(
        node => typeof node.type === 'string' && node.props.accessibilityRole === 'link',
      ),
    ).toHaveLength(1);
  });

  test('keeps the blank lines between paragraphs, and only those', () => {
    const text = 'Rank 1\n\nFirst paragraph.\nSame paragraph.\n\n\nCast:\n* Ann\n* Bo';
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(<Markdown text={text} />);
    });
    const flatten = (
      node: TestRenderer.ReactTestRendererNode | TestRenderer.ReactTestRendererNode[] | null,
    ): string => {
      if (node == null) return '';
      if (typeof node === 'string') return node;
      if (Array.isArray(node)) return node.map(flatten).join('');
      return flatten(node.children);
    };
    expect(flatten(renderer.toJSON())).toBe(
      'Rank 1\n\nFirst paragraph.\nSame paragraph.\n\nCast:\n\u2022\u00A0Ann\n\u2022\u00A0Bo',
    );
  });

  test('opens safe links and ignores unsafe ones', () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(<Markdown text={'[safe](https://example.test)'} />);
    });
    const link = renderer.root.find(node => node.props.accessibilityRole === 'link');
    act(() => link.props.onPress());
    expect(openURL).toHaveBeenCalledWith('https://example.test');

    openURL.mockClear();
    act(() => {
      renderer = TestRenderer.create(<Markdown text={'[unsafe](javascript:alert(1))'} />);
    });
    const unsafe = renderer.root.find(node => node.props.accessibilityRole === 'link');
    act(() => unsafe.props.onPress());
    expect(openURL).not.toHaveBeenCalled();
  });
});
