export interface ComputedStyle {
  rect: { x: number; y: number; width: number; height: number };
  width: number;
  height: number;
  paddingTop: number;
  paddingRight: number;
  paddingBottom: number;
  paddingLeft: number;
  marginTop: number;
  marginRight: number;
  marginBottom: number;
  marginLeft: number;
  gap: number;
  rowGap: number;
  fontSize: number;
  fontWeight: number;
  color: string;
  backgroundColor: string;
  borderTopWidth: number;
  borderColor: string;
  borderRadius: number;
  boxShadow: string;
  opacity: number;
  display: string;
  flexDirection: string;
  alignItems: string;
  justifyContent: string;
  flexWrap: string;
  textAlign: string;
  overflowX: string;
  lineHeight: string;
  fontFamily: string;
}

export interface LayerNode {
  instanceId: string;
  anchor: string;
  depth: number;
  tag: string;
  slot: string | null;
  label: string;
  text: string;
}

export type LeftTab = 'scenarios' | 'components' | 'layers' | 'tokens';
export type InspectorTab = 'design' | 'code';
export type CanvasTheme = 'dark' | 'light';
export type CanvasMode = 'inspect' | 'interact';
