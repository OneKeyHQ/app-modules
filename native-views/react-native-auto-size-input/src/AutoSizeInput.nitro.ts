import type {
  HybridView,
  HybridViewMethods,
  HybridViewProps,
} from 'react-native-nitro-modules';

export interface KeypadState {
  value: string;
  caret: number;
  revision: number;
  animated: boolean;
}

export interface AutoSizeInputProps extends HybridViewProps {
  // Text content
  mostRecentEventCount?: number;
  text?: string;
  prefix?: string;
  suffix?: string;
  placeholder?: string;

  // Font size control
  fontSize?: number;
  minFontSize?: number;

  // Multiline support
  multiline?: boolean;
  maxNumberOfLines?: number;

  // Styles
  textColor?: string;
  prefixColor?: string;
  suffixColor?: string;
  placeholderColor?: string;
  textAlign?: string;
  fontFamily?: string;
  fontWeight?: string;

  // Editable
  editable?: boolean;

  // Keyboard & input behavior
  keyboardType?: string;
  keyboardAppearance?: string;
  returnKeyType?: string;
  autoCorrect?: boolean;
  autoCapitalize?: string;
  selectionColor?: string;

  // Spacing
  prefixMarginRight?: number;
  suffixMarginLeft?: number;

  // Input box appearance
  showBorder?: boolean;
  inputBackgroundColor?: string;

  // Let input width grow with content and push suffix to the right
  contentAutoWidth?: boolean;

  // Keep prefix + input + suffix centered as a whole inside the container
  contentCentered?: boolean;

  // Single-line external keypad. Supply this instead of text.
  keypadState?: KeypadState;
  // Defaults to true on keypad entry and attachment. Manual focus is always available.
  keypadAutoFocus?: boolean;
  // Select the initial editable value once when entering keypad mode.
  keypadSelectAllOnEntry?: boolean;
  onKeypadSelection?: (value: string, start: number, end: number) => void;
  onKeypadInput?: (text: string, paste: boolean) => void;

  // Event callbacks
  onChangeText?: (text: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
}

export interface AutoSizeInputMethods extends HybridViewMethods {
  focus(): void;
  blur(): void;
}

export type AutoSizeInput = HybridView<
  AutoSizeInputProps,
  AutoSizeInputMethods
>;
