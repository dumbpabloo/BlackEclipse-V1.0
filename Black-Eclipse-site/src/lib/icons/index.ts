// ─── Icon set: Phosphor (aliased to legacy Lucide names) ───
// Central icon surface for the app. The UI was originally built on lucide-react;
// it now renders Phosphor icons, re-exported here under their original Lucide
// names so call sites (and the LucideIcon type) stay stable. Add new icons here
// rather than importing @phosphor-icons/react directly, so the set stays
// swappable in one place.

export type { Icon as LucideIcon } from '@phosphor-icons/react';

// One import per icon on purpose. The package root is a barrel over ~1,500 icon
// modules: importing it forces Vite (and every vitest worker) to transform and
// execute all of them (~25s per test file that touches an icon). The deep
// `dist/csr/<Name>` entries ship one module per icon, so a test only pays for
// the icons it actually pulls in. Keep adding icons here — never import the
// package root from app code.
import { Airplane as Phosphor_Airplane } from '@phosphor-icons/react/dist/csr/Airplane';
import { ArrowClockwise as Phosphor_ArrowClockwise } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { ArrowCounterClockwise as Phosphor_ArrowCounterClockwise } from '@phosphor-icons/react/dist/csr/ArrowCounterClockwise';
import { ArrowDown as Phosphor_ArrowDown } from '@phosphor-icons/react/dist/csr/ArrowDown';
import { ArrowDownRight as Phosphor_ArrowDownRight } from '@phosphor-icons/react/dist/csr/ArrowDownRight';
import { Archive as Phosphor_Archive } from '@phosphor-icons/react/dist/csr/Archive';
import { ArrowLineDown as Phosphor_ArrowDownToLine } from '@phosphor-icons/react/dist/csr/ArrowLineDown';
import { ArrowElbowDownLeft as Phosphor_ArrowElbowDownLeft } from '@phosphor-icons/react/dist/csr/ArrowElbowDownLeft';
import { ArrowLeft as Phosphor_ArrowLeft } from '@phosphor-icons/react/dist/csr/ArrowLeft';
import { ArrowRight as Phosphor_ArrowRight } from '@phosphor-icons/react/dist/csr/ArrowRight';
import { ArrowSquareOut as Phosphor_ArrowSquareOut } from '@phosphor-icons/react/dist/csr/ArrowSquareOut';
import { Broom as Phosphor_Broom } from '@phosphor-icons/react/dist/csr/Broom';
import { ArrowUUpLeft as Phosphor_ArrowUUpLeft } from '@phosphor-icons/react/dist/csr/ArrowUUpLeft';
import { ArrowUp as Phosphor_ArrowUp } from '@phosphor-icons/react/dist/csr/ArrowUp';
import { ArrowUpRight as Phosphor_ArrowUpRight } from '@phosphor-icons/react/dist/csr/ArrowUpRight';
import { Paperclip as Phosphor_Paperclip } from '@phosphor-icons/react/dist/csr/Paperclip';
import { ArrowsClockwise as Phosphor_ArrowsClockwise } from '@phosphor-icons/react/dist/csr/ArrowsClockwise';
import { ArrowsDownUp as Phosphor_ArrowsDownUp } from '@phosphor-icons/react/dist/csr/ArrowsDownUp';
import { ArrowsIn as Phosphor_ArrowsIn } from '@phosphor-icons/react/dist/csr/ArrowsIn';
import { ArrowsLeftRight as Phosphor_ArrowsLeftRight } from '@phosphor-icons/react/dist/csr/ArrowsLeftRight';
import { ArrowsOut as Phosphor_ArrowsOut } from '@phosphor-icons/react/dist/csr/ArrowsOut';
import { ArrowsOutCardinal as Phosphor_ArrowsOutCardinal } from '@phosphor-icons/react/dist/csr/ArrowsOutCardinal';
import { AppWindow as Phosphor_AppWindow } from '@phosphor-icons/react/dist/csr/AppWindow';
import { Export as Phosphor_Export } from '@phosphor-icons/react/dist/csr/Export';
import { Rows as Phosphor_Rows } from '@phosphor-icons/react/dist/csr/Rows';
import { CornersOut as Phosphor_CornersOut } from '@phosphor-icons/react/dist/csr/CornersOut';
import { CornersIn as Phosphor_CornersIn } from '@phosphor-icons/react/dist/csr/CornersIn';
import { Bank as Phosphor_Bank } from '@phosphor-icons/react/dist/csr/Bank';
import { Bell as Phosphor_Bell } from '@phosphor-icons/react/dist/csr/Bell';
import { BezierCurve as Phosphor_BezierCurve } from '@phosphor-icons/react/dist/csr/BezierCurve';
import { Boat as Phosphor_Boat } from '@phosphor-icons/react/dist/csr/Boat';
import { BookOpen as Phosphor_BookOpen } from '@phosphor-icons/react/dist/csr/BookOpen';
import { Bookmark as Phosphor_Bookmark } from '@phosphor-icons/react/dist/csr/Bookmark';
import { BookmarkSimple as Phosphor_BookmarkSimple } from '@phosphor-icons/react/dist/csr/BookmarkSimple';
import { Books as Phosphor_Books } from '@phosphor-icons/react/dist/csr/Books';
import { Brain as Phosphor_Brain } from '@phosphor-icons/react/dist/csr/Brain';
import { Briefcase as Phosphor_Briefcase } from '@phosphor-icons/react/dist/csr/Briefcase';
import { Buildings as Phosphor_Buildings } from '@phosphor-icons/react/dist/csr/Buildings';
import { Calculator as Phosphor_Calculator } from '@phosphor-icons/react/dist/csr/Calculator';
import { Calendar as Phosphor_Calendar } from '@phosphor-icons/react/dist/csr/Calendar';
import { CalendarBlank as Phosphor_CalendarBlank } from '@phosphor-icons/react/dist/csr/CalendarBlank';
import { CalendarCheck as Phosphor_CalendarCheck } from '@phosphor-icons/react/dist/csr/CalendarCheck';
import { Car as Phosphor_Car } from '@phosphor-icons/react/dist/csr/Car';
import { CaretDown as Phosphor_CaretDown } from '@phosphor-icons/react/dist/csr/CaretDown';
import { CaretLeft as Phosphor_CaretLeft } from '@phosphor-icons/react/dist/csr/CaretLeft';
import { CaretRight as Phosphor_CaretRight } from '@phosphor-icons/react/dist/csr/CaretRight';
import { CaretUp as Phosphor_CaretUp } from '@phosphor-icons/react/dist/csr/CaretUp';
import { ChartBar as Phosphor_ChartBar } from '@phosphor-icons/react/dist/csr/ChartBar';
import { ChartLine as Phosphor_ChartLine } from '@phosphor-icons/react/dist/csr/ChartLine';
import { ChartLineUp as Phosphor_ChartLineUp } from '@phosphor-icons/react/dist/csr/ChartLineUp';
import { ChartPie as Phosphor_ChartPie } from '@phosphor-icons/react/dist/csr/ChartPie';
import { ChartPieSlice as Phosphor_ChartPieSlice } from '@phosphor-icons/react/dist/csr/ChartPieSlice';
import { Chat as Phosphor_Chat } from '@phosphor-icons/react/dist/csr/Chat';
import { ChatsCircle as Phosphor_ChatsCircle } from '@phosphor-icons/react/dist/csr/ChatsCircle';
import { ChatText as Phosphor_ChatText } from '@phosphor-icons/react/dist/csr/ChatText';
import { Check as Phosphor_Check } from '@phosphor-icons/react/dist/csr/Check';
import { CheckCircle as Phosphor_CheckCircle } from '@phosphor-icons/react/dist/csr/CheckCircle';
import { Circle as Phosphor_Circle } from '@phosphor-icons/react/dist/csr/Circle';
import { CircleDashed as Phosphor_CircleDashed } from '@phosphor-icons/react/dist/csr/CircleDashed';
import { CircleNotch as Phosphor_CircleNotch } from '@phosphor-icons/react/dist/csr/CircleNotch';
import { Clock as Phosphor_Clock } from '@phosphor-icons/react/dist/csr/Clock';
import { ClockCounterClockwise as Phosphor_ClockCounterClockwise } from '@phosphor-icons/react/dist/csr/ClockCounterClockwise';
import { Cloud as Phosphor_Cloud } from '@phosphor-icons/react/dist/csr/Cloud';
import { Code as Phosphor_Code } from '@phosphor-icons/react/dist/csr/Code';
import { Coins as Phosphor_Coins } from '@phosphor-icons/react/dist/csr/Coins';
import { Columns as Phosphor_Columns } from '@phosphor-icons/react/dist/csr/Columns';
import { Command as Phosphor_Command } from '@phosphor-icons/react/dist/csr/Command';
import { Copy as Phosphor_Copy } from '@phosphor-icons/react/dist/csr/Copy';
import { Cpu as Phosphor_Cpu } from '@phosphor-icons/react/dist/csr/Cpu';
import { CurrencyDollar as Phosphor_CurrencyDollar } from '@phosphor-icons/react/dist/csr/CurrencyDollar';
import { Cursor as Phosphor_Cursor } from '@phosphor-icons/react/dist/csr/Cursor';
import { Database as Phosphor_Database } from '@phosphor-icons/react/dist/csr/Database';
import { Diamond as Phosphor_Diamond } from '@phosphor-icons/react/dist/csr/Diamond';
import { DotsSixVertical as Phosphor_DotsSixVertical } from '@phosphor-icons/react/dist/csr/DotsSixVertical';
import { DotsThree as Phosphor_DotsThree } from '@phosphor-icons/react/dist/csr/DotsThree';
import { Download as Phosphor_Download } from '@phosphor-icons/react/dist/csr/Download';
import { DiscordLogo as Phosphor_DiscordLogo } from '@phosphor-icons/react/dist/csr/DiscordLogo';
import { Drop as Phosphor_Drop } from '@phosphor-icons/react/dist/csr/Drop';
import { EnvelopeSimple as Phosphor_EnvelopeSimple } from '@phosphor-icons/react/dist/csr/EnvelopeSimple';
import { Eye as Phosphor_Eye } from '@phosphor-icons/react/dist/csr/Eye';
import { EyeSlash as Phosphor_EyeSlash } from '@phosphor-icons/react/dist/csr/EyeSlash';
import { Eyedropper as Phosphor_Eyedropper } from '@phosphor-icons/react/dist/csr/Eyedropper';
import { FileArrowDown as Phosphor_FileArrowDown } from '@phosphor-icons/react/dist/csr/FileArrowDown';
import { FileCode as Phosphor_FileCode } from '@phosphor-icons/react/dist/csr/FileCode';
import { FileJs as Phosphor_FileJs } from '@phosphor-icons/react/dist/csr/FileJs';
import { FilePlus as Phosphor_FilePlus } from '@phosphor-icons/react/dist/csr/FilePlus';
import { FileText as Phosphor_FileText } from '@phosphor-icons/react/dist/csr/FileText';
import { FileX as Phosphor_FileX } from '@phosphor-icons/react/dist/csr/FileX';
import { FileXls as Phosphor_FileXls } from '@phosphor-icons/react/dist/csr/FileXls';
import { Flame as Phosphor_Flame } from '@phosphor-icons/react/dist/csr/Flame';
import { Flask as Phosphor_Flask } from '@phosphor-icons/react/dist/csr/Flask';
import { FloppyDisk as Phosphor_FloppyDisk } from '@phosphor-icons/react/dist/csr/FloppyDisk';
import { Folder as Phosphor_Folder } from '@phosphor-icons/react/dist/csr/Folder';
import { FolderOpen as Phosphor_FolderOpen } from '@phosphor-icons/react/dist/csr/FolderOpen';
import { FolderPlus as Phosphor_FolderPlus } from '@phosphor-icons/react/dist/csr/FolderPlus';
import { FolderSimple as Phosphor_FolderSimple } from '@phosphor-icons/react/dist/csr/FolderSimple';
import { Funnel as Phosphor_Funnel } from '@phosphor-icons/react/dist/csr/Funnel';
import { Gauge as Phosphor_Gauge } from '@phosphor-icons/react/dist/csr/Gauge';
import { Gear as Phosphor_Gear } from '@phosphor-icons/react/dist/csr/Gear';
import { GearSix as Phosphor_GearSix } from '@phosphor-icons/react/dist/csr/GearSix';
import { Ghost as Phosphor_Ghost } from '@phosphor-icons/react/dist/csr/Ghost';
import { GitBranch as Phosphor_GitBranch } from '@phosphor-icons/react/dist/csr/GitBranch';
import { GitCommit as Phosphor_GitCommit } from '@phosphor-icons/react/dist/csr/GitCommit';
import { Globe as Phosphor_Globe } from '@phosphor-icons/react/dist/csr/Globe';
import { GlobeHemisphereWest as Phosphor_GlobeHemisphereWest } from '@phosphor-icons/react/dist/csr/GlobeHemisphereWest';
import { GlobeStand as Phosphor_GlobeStand } from '@phosphor-icons/react/dist/csr/GlobeStand';
import { GraduationCap as Phosphor_GraduationCap } from '@phosphor-icons/react/dist/csr/GraduationCap';
import { GridFour as Phosphor_GridFour } from '@phosphor-icons/react/dist/csr/GridFour';
import { GridNine as Phosphor_GridNine } from '@phosphor-icons/react/dist/csr/GridNine';
import { Hammer as Phosphor_Hammer } from '@phosphor-icons/react/dist/csr/Hammer';
import { Handshake as Phosphor_Handshake } from '@phosphor-icons/react/dist/csr/Handshake';
import { HardDrives as Phosphor_HardDrives } from '@phosphor-icons/react/dist/csr/HardDrives';
import { Heart as Phosphor_Heart } from '@phosphor-icons/react/dist/csr/Heart';
import { Heartbeat as Phosphor_Heartbeat } from '@phosphor-icons/react/dist/csr/Heartbeat';
import { House as Phosphor_House } from '@phosphor-icons/react/dist/csr/House';
import { Image as Phosphor_Image } from '@phosphor-icons/react/dist/csr/Image';
import { ImageSquare as Phosphor_ImageSquare } from '@phosphor-icons/react/dist/csr/ImageSquare';
import { Info as Phosphor_Info } from '@phosphor-icons/react/dist/csr/Info';
import { Key as Phosphor_Key } from '@phosphor-icons/react/dist/csr/Key';
import { Keyboard as Phosphor_Keyboard } from '@phosphor-icons/react/dist/csr/Keyboard';
import { Layout as Phosphor_Layout } from '@phosphor-icons/react/dist/csr/Layout';
import { Lightbulb as Phosphor_Lightbulb } from '@phosphor-icons/react/dist/csr/Lightbulb';
import { Lightning as Phosphor_Lightning } from '@phosphor-icons/react/dist/csr/Lightning';
import { Link as Phosphor_Link } from '@phosphor-icons/react/dist/csr/Link';
import { List as Phosphor_List } from '@phosphor-icons/react/dist/csr/List';
import { ListChecks as Phosphor_ListChecks } from '@phosphor-icons/react/dist/csr/ListChecks';
import { Lock as Phosphor_Lock } from '@phosphor-icons/react/dist/csr/Lock';
import { MagicWand as Phosphor_MagicWand } from '@phosphor-icons/react/dist/csr/MagicWand';
import { MagnifyingGlass as Phosphor_MagnifyingGlass } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { Magnet as Phosphor_Magnet } from '@phosphor-icons/react/dist/csr/Magnet';
import { MagnifyingGlassMinus as Phosphor_MagnifyingGlassMinus } from '@phosphor-icons/react/dist/csr/MagnifyingGlassMinus';
import { MagnifyingGlassPlus as Phosphor_MagnifyingGlassPlus } from '@phosphor-icons/react/dist/csr/MagnifyingGlassPlus';
import { MapPin as Phosphor_MapPin } from '@phosphor-icons/react/dist/csr/MapPin';
import { Medal as Phosphor_Medal } from '@phosphor-icons/react/dist/csr/Medal';
import { Microphone as Phosphor_Microphone } from '@phosphor-icons/react/dist/csr/Microphone';
import { Minus as Phosphor_Minus } from '@phosphor-icons/react/dist/csr/Minus';
import { MinusCircle as Phosphor_MinusCircle } from '@phosphor-icons/react/dist/csr/MinusCircle';
import { Monitor as Phosphor_Monitor } from '@phosphor-icons/react/dist/csr/Monitor';
import { MusicNotes as Phosphor_MusicNotes } from '@phosphor-icons/react/dist/csr/MusicNotes';
import { Network as Phosphor_Network } from '@phosphor-icons/react/dist/csr/Network';
import { Newspaper as Phosphor_Newspaper } from '@phosphor-icons/react/dist/csr/Newspaper';
import { Note as Phosphor_Note } from '@phosphor-icons/react/dist/csr/Note';
import { Package as Phosphor_Package } from '@phosphor-icons/react/dist/csr/Package';
import { Palette as Phosphor_Palette } from '@phosphor-icons/react/dist/csr/Palette';
import { Path as Phosphor_Path } from '@phosphor-icons/react/dist/csr/Path';
import { Pause as Phosphor_Pause } from '@phosphor-icons/react/dist/csr/Pause';
import { PenNib as Phosphor_PenNib } from '@phosphor-icons/react/dist/csr/PenNib';
import { Pencil as Phosphor_Pencil } from '@phosphor-icons/react/dist/csr/Pencil';
import { PencilLine as Phosphor_PencilLine } from '@phosphor-icons/react/dist/csr/PencilLine';
import { PencilSimple as Phosphor_PencilSimple } from '@phosphor-icons/react/dist/csr/PencilSimple';
import { Percent as Phosphor_Percent } from '@phosphor-icons/react/dist/csr/Percent';
import { Person as Phosphor_Person } from '@phosphor-icons/react/dist/csr/Person';
import { PiggyBank as Phosphor_PiggyBank } from '@phosphor-icons/react/dist/csr/PiggyBank';
import { Planet as Phosphor_Planet } from '@phosphor-icons/react/dist/csr/Planet';
import { Plant as Phosphor_Plant } from '@phosphor-icons/react/dist/csr/Plant';
import { Play as Phosphor_Play } from '@phosphor-icons/react/dist/csr/Play';
import { Plug as Phosphor_Plug } from '@phosphor-icons/react/dist/csr/Plug';
import { Plugs as Phosphor_Plugs } from '@phosphor-icons/react/dist/csr/Plugs';
import { Plus as Phosphor_Plus } from '@phosphor-icons/react/dist/csr/Plus';
import { Power as Phosphor_Power } from '@phosphor-icons/react/dist/csr/Power';
import { Prohibit as Phosphor_Prohibit } from '@phosphor-icons/react/dist/csr/Prohibit';
import { Pulse as Phosphor_Pulse } from '@phosphor-icons/react/dist/csr/Pulse';
import { PushPin as Phosphor_PushPin } from '@phosphor-icons/react/dist/csr/PushPin';
import { PushPinSlash as Phosphor_PushPinSlash } from '@phosphor-icons/react/dist/csr/PushPinSlash';
import { Question as Phosphor_Question } from '@phosphor-icons/react/dist/csr/Question';
import { Radio as Phosphor_Radio } from '@phosphor-icons/react/dist/csr/Radio';
import { Rss as Phosphor_Rss } from '@phosphor-icons/react/dist/csr/Rss';
import { Robot as Phosphor_Robot } from '@phosphor-icons/react/dist/csr/Robot';
import { Rocket as Phosphor_Rocket } from '@phosphor-icons/react/dist/csr/Rocket';
import { Ruler as Phosphor_Ruler } from '@phosphor-icons/react/dist/csr/Ruler';
import { Scan as Phosphor_Scan } from '@phosphor-icons/react/dist/csr/Scan';
import { Scissors as Phosphor_Scissors } from '@phosphor-icons/react/dist/csr/Scissors';
import { Scroll as Phosphor_Scroll } from '@phosphor-icons/react/dist/csr/Scroll';
import { Shield as Phosphor_Shield } from '@phosphor-icons/react/dist/csr/Shield';
import { ShieldCheck as Phosphor_ShieldCheck } from '@phosphor-icons/react/dist/csr/ShieldCheck';
import { ShieldChevron as Phosphor_ShieldChevron } from '@phosphor-icons/react/dist/csr/ShieldChevron';
import { ShieldPlus as Phosphor_ShieldPlus } from '@phosphor-icons/react/dist/csr/ShieldPlus';
import { ShieldSlash as Phosphor_ShieldSlash } from '@phosphor-icons/react/dist/csr/ShieldSlash';
import { ShieldWarning as Phosphor_ShieldWarning } from '@phosphor-icons/react/dist/csr/ShieldWarning';
import { Sidebar as Phosphor_Sidebar } from '@phosphor-icons/react/dist/csr/Sidebar';
import { SidebarSimple as Phosphor_SidebarSimple } from '@phosphor-icons/react/dist/csr/SidebarSimple';
import { Sigma as Phosphor_Sigma } from '@phosphor-icons/react/dist/csr/Sigma';
import { Sliders as Phosphor_Sliders } from '@phosphor-icons/react/dist/csr/Sliders';
import { SlidersHorizontal as Phosphor_SlidersHorizontal } from '@phosphor-icons/react/dist/csr/SlidersHorizontal';
import { Shuffle as Phosphor_Shuffle } from '@phosphor-icons/react/dist/csr/Shuffle';
import { SlackLogo as Phosphor_SlackLogo } from '@phosphor-icons/react/dist/csr/SlackLogo';
import { GoogleLogo as Phosphor_GoogleLogo } from '@phosphor-icons/react/dist/csr/GoogleLogo';
import { MicrosoftTeamsLogo as Phosphor_MicrosoftTeamsLogo } from '@phosphor-icons/react/dist/csr/MicrosoftTeamsLogo';
import { Sparkle as Phosphor_Sparkle } from '@phosphor-icons/react/dist/csr/Sparkle';
import { SpeakerHigh as Phosphor_SpeakerHigh } from '@phosphor-icons/react/dist/csr/SpeakerHigh';
import { SpeakerSlash as Phosphor_SpeakerSlash } from '@phosphor-icons/react/dist/csr/SpeakerSlash';
import { Square as Phosphor_Square } from '@phosphor-icons/react/dist/csr/Square';
import { SquaresFour as Phosphor_SquaresFour } from '@phosphor-icons/react/dist/csr/SquaresFour';
import { Stack as Phosphor_Stack } from '@phosphor-icons/react/dist/csr/Stack';
import { Star as Phosphor_Star } from '@phosphor-icons/react/dist/csr/Star';
import { Sun as Phosphor_Sun } from '@phosphor-icons/react/dist/csr/Sun';
import { Moon as Phosphor_Moon } from '@phosphor-icons/react/dist/csr/Moon';
import { Table as Phosphor_Table } from '@phosphor-icons/react/dist/csr/Table';
import { Target as Phosphor_Target } from '@phosphor-icons/react/dist/csr/Target';
import { Terminal as Phosphor_Terminal } from '@phosphor-icons/react/dist/csr/Terminal';
import { TerminalWindow as Phosphor_TerminalWindow } from '@phosphor-icons/react/dist/csr/TerminalWindow';
import { TelegramLogo as Phosphor_TelegramLogo } from '@phosphor-icons/react/dist/csr/TelegramLogo';
import { TextT as Phosphor_TextT } from '@phosphor-icons/react/dist/csr/TextT';
import { ThumbsDown as Phosphor_ThumbsDown } from '@phosphor-icons/react/dist/csr/ThumbsDown';
import { ThumbsUp as Phosphor_ThumbsUp } from '@phosphor-icons/react/dist/csr/ThumbsUp';
import { Timer as Phosphor_Timer } from '@phosphor-icons/react/dist/csr/Timer';
import { Translate as Phosphor_Translate } from '@phosphor-icons/react/dist/csr/Translate';
import { Trash as Phosphor_Trash } from '@phosphor-icons/react/dist/csr/Trash';
import { Tray as Phosphor_Tray } from '@phosphor-icons/react/dist/csr/Tray';
import { TrendDown as Phosphor_TrendDown } from '@phosphor-icons/react/dist/csr/TrendDown';
import { TrendUp as Phosphor_TrendUp } from '@phosphor-icons/react/dist/csr/TrendUp';
import { Trophy as Phosphor_Trophy } from '@phosphor-icons/react/dist/csr/Trophy';
import { Upload as Phosphor_Upload } from '@phosphor-icons/react/dist/csr/Upload';
import { User as Phosphor_User } from '@phosphor-icons/react/dist/csr/User';
import { Users as Phosphor_Users } from '@phosphor-icons/react/dist/csr/Users';
import { UsersThree as Phosphor_UsersThree } from '@phosphor-icons/react/dist/csr/UsersThree';
import { Wallet as Phosphor_Wallet } from '@phosphor-icons/react/dist/csr/Wallet';
import { Warning as Phosphor_Warning } from '@phosphor-icons/react/dist/csr/Warning';
import { WarningCircle as Phosphor_WarningCircle } from '@phosphor-icons/react/dist/csr/WarningCircle';
import { WebhooksLogo as Phosphor_WebhooksLogo } from '@phosphor-icons/react/dist/csr/WebhooksLogo';
import { WhatsappLogo as Phosphor_WhatsappLogo } from '@phosphor-icons/react/dist/csr/WhatsappLogo';
import { Wrench as Phosphor_Wrench } from '@phosphor-icons/react/dist/csr/Wrench';
import { X as Phosphor_X } from '@phosphor-icons/react/dist/csr/X';
import { XCircle as Phosphor_XCircle } from '@phosphor-icons/react/dist/csr/XCircle';
import { Triangle as Phosphor_Triangle } from '@phosphor-icons/react/dist/csr/Triangle';
import { Hexagon as Phosphor_Hexagon } from '@phosphor-icons/react/dist/csr/Hexagon';
import { Pentagon as Phosphor_Pentagon } from '@phosphor-icons/react/dist/csr/Pentagon';
import { Octagon as Phosphor_Octagon } from '@phosphor-icons/react/dist/csr/Octagon';
import { PaintBrush as Phosphor_PaintBrush } from '@phosphor-icons/react/dist/csr/PaintBrush';
import { Highlighter as Phosphor_Highlighter } from '@phosphor-icons/react/dist/csr/Highlighter';
import { Rectangle as Phosphor_Rectangle } from '@phosphor-icons/react/dist/csr/Rectangle';
import { Selection as Phosphor_Selection } from '@phosphor-icons/react/dist/csr/Selection';

export {
  Phosphor_Person as Accessibility,
  Phosphor_Pulse as Activity,
  Phosphor_WarningCircle as AlertCircle,
  Phosphor_WarningCircle as WarningCircle,
  Phosphor_Warning as AlertTriangle,
  Phosphor_ArrowDown as ArrowDown,
  Phosphor_ArrowDownRight as ArrowDownRight,
  Phosphor_ArrowDownToLine as ArrowDownToLine,
  Phosphor_AppWindow as AppWindow,
  Phosphor_Export as Export,
  Phosphor_Rows as Rows3,
  Phosphor_CornersOut as CornersOut,
  Phosphor_CornersIn as CornersIn,
  Phosphor_ArrowLeft as ArrowLeft,
  Phosphor_ArrowsLeftRight as ArrowLeftRight,
  Phosphor_ArrowRight as ArrowRight,
  Phosphor_ArrowUp as ArrowUp,
  Phosphor_ArrowsDownUp as ArrowUpDown,
  Phosphor_ArrowUpRight as ArrowUpRight,
  Phosphor_Medal as Award,
  Phosphor_ChartBar as BarChart2,
  Phosphor_ChartBar as BarChart3,
  Phosphor_Bell as Bell,
  Phosphor_SquaresFour as Blocks,
  Phosphor_Bookmark as Bookmark,
  Phosphor_BookmarkSimple as BookmarkPlus,
  Phosphor_BookOpen as BookOpen,
  Phosphor_Robot as Bot,
  Phosphor_Package as Boxes,
  Phosphor_Brain as Brain,
  Phosphor_Brain as BrainCircuit,
  Phosphor_Briefcase as Briefcase,
  Phosphor_Buildings as Building2,
  Phosphor_Calculator as Calculator,
  Phosphor_CalendarBlank as CalendarClock,
  Phosphor_Calendar as CalendarDays,
  Phosphor_CalendarCheck as CalendarRange,
  Phosphor_ChartLineUp as CandlestickChart,
  Phosphor_Car as Car,
  Phosphor_ChartLineUp as ChartCandlestick,
  Phosphor_ChartLine as ChartLine,
  Phosphor_ChartLine as ChartNoAxesCombined,
  Phosphor_ChartPie as ChartPie,
  Phosphor_Check as Check,
  Phosphor_CheckCircle as CheckCircle2,
  Phosphor_Check as CheckIcon,
  Phosphor_ChatsCircle as ChatsCircle,
  Phosphor_CaretDown as ChevronDown,
  Phosphor_CaretDown as ChevronDownIcon,
  Phosphor_CaretLeft as ChevronLeft,
  Phosphor_CaretRight as ChevronRight,
  Phosphor_CaretRight as ChevronRightIcon,
  Phosphor_CaretUp as ChevronUp,
  Phosphor_CaretUp as ChevronUpIcon,
  Phosphor_CircleDashed as CircleDashed,
  Phosphor_Circle as Circle,
  Phosphor_Circle as CircleDot,
  Phosphor_Clock as Clock,
  Phosphor_Prohibit as CircleSlash,
  Phosphor_Gear as Cog,
  Phosphor_Coins as Coins,
  Phosphor_Cloud as Cloud,
  Phosphor_Columns as Columns3,
  Phosphor_Command as Command,
  Phosphor_Archive as Archive,
  Phosphor_Copy as Copy,
  Phosphor_ArrowElbowDownLeft as CornerDownLeft,
  Phosphor_Cpu as Cpu,
  Phosphor_Database as Database,
  Phosphor_CurrencyDollar as DollarSign,
  Phosphor_DiscordLogo as DiscordLogo,
  Phosphor_Download as Download,
  Phosphor_Drop as Droplets,
  Phosphor_ArrowSquareOut as ExternalLink,
  Phosphor_ArrowSquareOut as SquareArrowOutUpRight,
  Phosphor_Eye as Eye,
  Phosphor_EyeSlash as EyeOff,
  Phosphor_EnvelopeSimple as Mail,
  Phosphor_Code as Code,
  Phosphor_FileCode as FileCode2,
  Phosphor_FileJs as FileJson,
  Phosphor_FileArrowDown as FileOutput,
  Phosphor_FilePlus as FilePlus,
  Phosphor_FileXls as FileSpreadsheet,
  Phosphor_FileText as FileText,
  Phosphor_FileX as FileWarning,
  Phosphor_Funnel as Filter,
  Phosphor_Flame as Flame,
  Phosphor_Flask as FlaskConical,
  Phosphor_Folder as Folder,
  Phosphor_FolderSimple as FolderGit2,
  Phosphor_FolderOpen as FolderOpen,
  Phosphor_FolderPlus as FolderPlus,
  Phosphor_Gauge as Gauge,
  Phosphor_Diamond as Gem,
  Phosphor_GitBranch as GitBranch,
  Phosphor_GitCommit as GitCommitHorizontal,
  Phosphor_Ghost as Ghost,
  Phosphor_Globe as Globe,
  Phosphor_GlobeHemisphereWest as Globe2,
  Phosphor_GlobeStand as GlobeStand,
  Phosphor_GraduationCap as GraduationCap,
  Phosphor_GridFour as Grid2x2,
  Phosphor_GridNine as Grid3x3,
  Phosphor_DotsSixVertical as GripVertical,
  Phosphor_Hammer as Hammer,
  Phosphor_Heart as Heart,
  Phosphor_Handshake as Handshake,
  Phosphor_Heartbeat as HeartPulse,
  Phosphor_Question as HelpCircle,
  Phosphor_ClockCounterClockwise as History,  Phosphor_House as Home,
  Phosphor_Image as Image,
  Phosphor_ImageSquare as ImagePlus,
  Phosphor_Tray as Inbox,
  Phosphor_Info as Info,
  Phosphor_Broom as Broom,
  Phosphor_Keyboard as Keyboard,
  Phosphor_Key as KeyRound,
  Phosphor_Bank as Landmark,
  Phosphor_Translate as Languages,
  Phosphor_Stack as Layers,
  Phosphor_Stack as Layers2,
  Phosphor_SquaresFour as LayoutDashboard,
  Phosphor_SquaresFour as LayoutGrid,
  Phosphor_Layout as LayoutTemplate,
  Phosphor_Books as Library,
  Phosphor_Lightbulb as Lightbulb,
  Phosphor_ChartLine as LineChart,
  Phosphor_Link as Link2,
  Phosphor_List as List,
  Phosphor_ListChecks as ListChecks,
  Phosphor_CircleNotch as Loader2,
  Phosphor_Lock as Lock,
  Phosphor_MapPin as MapPin,
  Phosphor_ArrowsOut as Maximize2,
  Phosphor_List as Menu,
  Phosphor_Chat as MessageSquare,
  Phosphor_ChatText as MessageSquareText,
  Phosphor_Microphone as Mic,
  Phosphor_ArrowsIn as Minimize2,
  Phosphor_Minus as Minus,
  Phosphor_MinusCircle as MinusCircle,
  Phosphor_Monitor as Monitor,
  Phosphor_DotsThree as MoreHorizontal,
  Phosphor_Cursor as MousePointer2,
  Phosphor_ArrowsOutCardinal as MoveDiagonal,
  Phosphor_DotsSixVertical as MoveVertical,
  Phosphor_MusicNotes as Music2,
  Phosphor_Network as Network,
  Phosphor_Newspaper as Newspaper,
  Phosphor_XCircle as OctagonX,
  Phosphor_Planet as Orbit,
  Phosphor_Palette as Palette,
  Phosphor_Sidebar as PanelLeft,
  Phosphor_SidebarSimple as PanelRight,
  Phosphor_Pause as Pause,
  Phosphor_Pencil as Pencil,
  Phosphor_PencilLine as PencilLine,
  Phosphor_PenNib as PenTool,
  Phosphor_Percent as Percent,
  Phosphor_ChartPieSlice as PieChart,
  Phosphor_PiggyBank as PiggyBank,
  Phosphor_PushPin as Pin,
  Phosphor_PushPinSlash as PinOff,
  Phosphor_Eyedropper as Pipette,
  Phosphor_Airplane as Plane,
  Phosphor_Play as Play,
  Phosphor_Plug as Plug,
  Phosphor_Plus as Plus,
  Phosphor_Paperclip as Paperclip,
  Phosphor_Power as Power,
  Phosphor_Radio as Radio,
  Phosphor_Rss as Rss,
  Phosphor_ArrowClockwise as Redo2,
  Phosphor_ArrowsClockwise as RefreshCcw,
  Phosphor_ArrowsClockwise as RefreshCw,
  Phosphor_Rocket as Rocket,
  Phosphor_ArrowCounterClockwise as RotateCcw,
  Phosphor_Ruler as Ruler,
  Phosphor_FloppyDisk as Save,
  Phosphor_Eye as ScanEye,
  Phosphor_Scan as ScanSearch,
  Phosphor_Scissors as Scissors,
  Phosphor_Scroll as ScrollText,
  Phosphor_MagnifyingGlass as Search,
  Phosphor_MagnifyingGlassMinus as SearchX,
  Phosphor_HardDrives as Server,
  Phosphor_GearSix as Settings,
  Phosphor_SlidersHorizontal as Settings2,
  Phosphor_Shield as Shield,
  Phosphor_ShieldWarning as ShieldAlert,
  Phosphor_ShieldCheck as ShieldCheck,
  Phosphor_ShieldPlus as ShieldPlus,
  Phosphor_ShieldSlash as ShieldOff,
  Phosphor_ShieldChevron as ShieldQuestion,
  Phosphor_Boat as Ship,
  Phosphor_Sigma as Sigma,
  Phosphor_Sliders as Sliders,
  Phosphor_SlidersHorizontal as SlidersHorizontal,
  Phosphor_Shuffle as Shuffle,
  Phosphor_SlackLogo as SlackLogo,
  Phosphor_GoogleLogo as GoogleLogo,
  Phosphor_MicrosoftTeamsLogo as MicrosoftTeamsLogo,
  Phosphor_Sparkle as Sparkles,
  Phosphor_BezierCurve as Spline,
  Phosphor_Plant as Sprout,
  Phosphor_Square as Square,
  Phosphor_Code as SquareCode,
  Phosphor_PencilSimple as SquarePen,
  Phosphor_TerminalWindow as SquareTerminal,
  Phosphor_Star as Star,
  Phosphor_Note as StickyNote,
  Phosphor_Sun as Sun,
  Phosphor_Moon as Moon,
  Phosphor_Table as Table2,
  Phosphor_Target as Target,
  Phosphor_Terminal as Terminal,
  Phosphor_TelegramLogo as TelegramLogo,
  Phosphor_ThumbsDown as ThumbsDown,
  Phosphor_ThumbsUp as ThumbsUp,
  Phosphor_Timer as Timer,
  Phosphor_Trash as Trash2,
  Phosphor_TrendDown as TrendingDown,
  Phosphor_TrendUp as TrendingUp,
  Phosphor_Trophy as Trophy,
  Phosphor_TextT as Type,
  Phosphor_ArrowUUpLeft as Undo2,
  Phosphor_Plugs as Unplug,
  Phosphor_Upload as Upload,
  Phosphor_User as User,
  Phosphor_Users as Users,
  Phosphor_UsersThree as UsersThree,
  Phosphor_SpeakerHigh as Volume2,
  Phosphor_SpeakerSlash as VolumeX,
  Phosphor_Wallet as Wallet,
  Phosphor_MagicWand as Wand2,
  Phosphor_MagicWand as WandSparkles,
  Phosphor_Path as Waypoints,
  Phosphor_WebhooksLogo as Webhook,
  Phosphor_WhatsappLogo as WhatsappLogo,
  Phosphor_Wrench as Wrench,
  Phosphor_X as X,
  Phosphor_XCircle as XCircle,
  Phosphor_X as XIcon,
  Phosphor_Lightning as Zap,
  Phosphor_MagnifyingGlassPlus as ZoomIn,
  Phosphor_MagnifyingGlassMinus as ZoomOut,
  Phosphor_Diamond as Diamond,
  Phosphor_Triangle as Triangle,
  Phosphor_Hexagon as Hexagon,
  Phosphor_Pentagon as Pentagon,
  Phosphor_Octagon as Octagon,
  Phosphor_PaintBrush as Brush,
  Phosphor_Highlighter as Highlighter,
  Phosphor_Rectangle as Rectangle,
  Phosphor_Magnet as Magnet,
  Phosphor_Selection as Marquee,
};
