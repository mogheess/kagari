import React, { useMemo } from 'react';
import {
  Linking,
  Platform,
  StyleSheet,
  Text,
  type StyleProp,
  type TextStyle,
} from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import {
  parseMarkdown,
  type InlineToken,
  type MarkdownBlock,
} from '../utils/markdown';

interface MarkdownProps {
  text: string;
  numberOfLines?: number;
  style?: StyleProp<TextStyle>;
}

const MONOSPACE = Platform.select({
  android: 'monospace',
  ios: 'Menlo',
  default: 'monospace',
});

function openLink(url: string): void {
  const trimmed = url.trim();
  if (!/^(https?:|mailto:)/i.test(trimmed)) return;
  Linking.openURL(trimmed).catch(() => {});
}

function renderInline(
  tokens: InlineToken[],
  keyPrefix: string,
  colors: { accent: string; surface: string; text: string },
): React.ReactNode[] {
  return tokens.map((token, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (token.kind) {
      case 'text':
        return token.text;
      case 'break':
        return '\n';
      case 'code':
        return (
          <Text
            key={key}
            style={[styles.inlineCode, { backgroundColor: colors.surface, color: colors.text }]}
          >
            {token.text}
          </Text>
        );
      case 'bold':
        return (
          <Text key={key} style={styles.bold}>
            {renderInline(token.children, key, colors)}
          </Text>
        );
      case 'italic':
        return (
          <Text key={key} style={styles.italic}>
            {renderInline(token.children, key, colors)}
          </Text>
        );
      case 'boldItalic':
        return (
          <Text key={key} style={[styles.bold, styles.italic]}>
            {renderInline(token.children, key, colors)}
          </Text>
        );
      case 'strike':
        return (
          <Text key={key} style={styles.strike}>
            {renderInline(token.children, key, colors)}
          </Text>
        );
      case 'link':
        return (
          <Text
            key={key}
            accessibilityRole="link"
            style={[styles.link, { color: colors.accent }]}
            onPress={() => openLink(token.url)}
          >
            {renderInline(token.children, key, colors)}
          </Text>
        );
      case 'image': {
        const label = token.alt || token.url;
        if (/^(https?:|mailto:)/i.test(token.url)) {
          return (
            <Text
              key={key}
              accessibilityRole="link"
              style={[styles.link, { color: colors.accent }]}
              onPress={() => openLink(token.url)}
            >
              {label}
            </Text>
          );
        }
        return label;
      }
    }
  });
}

function renderBlock(
  block: MarkdownBlock,
  key: string,
  colors: { accent: string; surface: string; text: string; textFaint: string },
): React.ReactNode {
  switch (block.kind) {
    case 'heading': {
      const size = [19, 17, 16, 15, 14, 13][Math.min(5, Math.max(0, block.level - 1))];
      return (
        <Text
          key={key}
          style={[styles.heading, { fontSize: size, lineHeight: Math.round(size * 1.35), color: colors.text }]}
        >
          {renderInline(block.children, key, colors)}
        </Text>
      );
    }
    case 'paragraph':
      return <Text key={key}>{renderInline(block.children, key, colors)}</Text>;
    case 'listItem': {
      const indent = '\u00A0\u00A0'.repeat(block.depth);
      const marker = block.ordered ? `${block.number ?? 1}.` : '\u2022';
      return (
        <Text key={key}>
          <Text style={[styles.marker, { color: colors.accent }]}>
            {`${indent}${marker}\u00A0`}
          </Text>
          {renderInline(block.children, key, colors)}
        </Text>
      );
    }
    case 'quote': {
      const prefix = `${'\u2502 '.repeat(block.depth)}`;
      return (
        <Text key={key}>
          <Text style={[styles.marker, { color: colors.accent }]}>{prefix}</Text>
          {renderInline(block.children, key, colors)}
        </Text>
      );
    }
    case 'code':
      return (
        <Text
          key={key}
          style={[
            styles.codeBlock,
            { backgroundColor: colors.surface, color: colors.text, fontFamily: MONOSPACE },
          ]}
        >
          {block.text}
        </Text>
      );
    case 'rule':
      return (
        <Text key={key} style={{ color: colors.textFaint }}>
          {'\u2500'.repeat(18)}
        </Text>
      );
  }
}

/**
 * Renders a manga description with common Markdown formatting. Everything lives
 * inside one `Text` so `numberOfLines` can collapse it and links stay tappable.
 */
export function Markdown({ text, numberOfLines, style }: MarkdownProps) {
  const theme = useTheme();
  const blocks = useMemo(() => parseMarkdown(text), [text]);

  if (blocks.length === 0) return null;

  const colors = {
    accent: theme.colors.accent,
    surface: theme.colors.surface,
    text: theme.colors.text,
    textFaint: theme.colors.textFaint,
  };
  const children: React.ReactNode[] = [];
  blocks.forEach((block, index) => {
    if (index > 0) children.push('\n');
    children.push(renderBlock(block, `block-${index}`, colors));
  });

  return (
    <Text
      numberOfLines={numberOfLines}
      style={[theme.typography.body, { color: theme.colors.textMuted }, style]}
    >
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  heading: {
    fontWeight: '700',
  },
  bold: {
    fontWeight: '700',
  },
  marker: {
    fontWeight: '700',
  },
  italic: {
    fontStyle: 'italic',
  },
  strike: {
    textDecorationLine: 'line-through',
  },
  link: {
    textDecorationLine: 'underline',
  },
  inlineCode: {
    fontFamily: MONOSPACE,
  },
  codeBlock: {
    fontFamily: MONOSPACE,
    fontSize: 13,
    lineHeight: 19,
  },
});
