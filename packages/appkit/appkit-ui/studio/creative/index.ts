/**
 * The creative studio kit (docs/creative-apps.md § the shared studio kit): the screen grammar every creative app
 * shares, once. An app uses these parts and adds only its own tools and sections.
 */
export { ToolStrip, ColorSwatches, type ToolMode } from "./ToolStrip";
export { FillStrokeSwatches, type PaintTarget } from "./FillStroke";
export { OptionsBar, OptionField, OptionsSeparator, StatusBar, Banner, TaskTabs, DEFAULT_ZOOM_PRESETS, type Hint } from "./bars";
export { Inspector, InspectorSection, InspectorSubhead, InspectorEmpty, IconAction, IconMenu, QuickActions, type QuickAction, type QuickChoice } from "./Inspector";
export { NumberField, SliderRow, FieldRow, ColorField, SelectField, SegmentedField, FileField, formatNumber } from "./fields";
export { LayerList, LayerActionIcon, type LayerItem, type LayerEffect } from "./LayerList";
export { ToolSearch } from "./ToolSearch";
export { ToolHub, type HubTool, type HubHue } from "./ToolHub";
export { ThumbGrid, Filmstrip, type Thumb, type FilmFrame } from "./ThumbGrid";
export { useCommands, rankCommands, fuzzyScore, type StudioCommand, type CommandSet } from "./useCommands";
export { matchesShortcut, showShortcut, isTyping, isAnnotating, ownsKeys } from "./keys";
export { KitIcon } from "./icons";
// The floating actions under a selection are the selection palette (one implementation; `max` gives it the "…").
export { SelectionPalette, resolveSelectionPalette, rectFrom, type SelectionPaletteAction, type SelectionPaletteSource } from "../../_shared/SelectionPalette";
