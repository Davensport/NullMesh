export {
  ZeroizeBuffer,
  PanicWipeRegistry,
  toBase64Url,
  fromBase64Url,
  type WipeableStore,
  type CloseableResource,
  type PanicWipeReport,
} from './memory/zeroize.js';

export {
  EphemeralChatStore,
  DEFAULT_CHAT_CAPACITY,
  MAX_CHAT_MESSAGE_BYTES,
  type ChatChannel,
  type EphemeralChatSlot,
  type EphemeralChatView,
  type AppendMessageInput,
} from './memory/ringBuffer.js';

export {
  DiagnosticLogStore,
  type DiagnosticLogCategory,
  type DiagnosticLogEntry,
} from './memory/diagnosticLog.js';

export {
  ROOM_SECRET_BYTES,
  INVITE_URI_PREFIX,
  formatRoomInviteUri,
  generateRoomInvite,
  parseRoomInvite,
  parseRoomInviteDetails,
  deriveRendezvousToken,
  deriveRoomSignalingKey,
  deriveRoomMediaKeyMaterial,
  EphemeralIdentity,
  ReplayGuard,
  encryptEnvelope,
  decryptEnvelope,
  type EncryptedEnvelope,
  type RoomInvite,
  type ParsedRoomInvite,
  type MediaEpochMaterial,
} from './crypto/e2ee.js';

export {
  SFrameCryptoEngine,
  SFRAME_HEADER_BYTES,
  SFRAME_TAG_BYTES,
} from './crypto/sframe.js';

export {
  FILE_CHUNK_SIZE,
  MAX_RAM_FILE_BYTES,
  FILE_FRAME_VERSION,
  FILE_FRAME_HEADER_BYTES,
  generateTransferId,
  transferIdToBytes,
  bytesToTransferId,
  encryptFileChunk,
  decryptFileChunk,
  formatFileSize,
} from './crypto/fileTransferCrypto.js';

export {
  decodeLeb128,
  encodeLeb128,
  encryptVideoFrame,
  decryptVideoFrame,
  isAv1Bitstream,
  isAnnexBBitstream,
  measureH264SliceHeaderPrefixBytes,
} from './crypto/videoFraming.js';

export {
  MAX_ROOM_PEERS,
  MIN_SCREEN_SLOTS,
  MAX_SCREEN_SLOTS,
  DEFAULT_SCREEN_SLOTS,
  isPolitePeer,
  RoomController,
  type IceRouteType,
  type ConnectionLifecycleState,
  type PeerState,
  type AddPeerResult,
} from './room/meshState.js';

export {
  ScreenShareSlotGuard,
  getSlotKey,
  type ScreenShareSlotClaim,
  type SlotClaimResult,
} from './media/slotGuard.js';

export {
  VIDEO_PRESETS,
  AUDIO_PROFILES,
  orderVideoCodecs,
  prioritizeVideoCodecInSdp,
  optimizeOpusSdp,
  type VideoCodecPreference,
  type VideoQualityPreset,
  type VideoPresetId,
  type AudioProfileId,
  type AudioProfile,
  type RtpCodecDescriptor,
} from './media/codecNegotiator.js';

export {
  MeshBandwidthController,
  DEFAULT_SOURCE_SPEC,
  computeSmartStreamBitrateBps,
  type ViewerQualityRequest,
  type PeerEncodingParams,
  type PeerStatsSample,
  type PeerBandwidthSnapshot,
  type MeshBandwidthSummary,
} from './media/bandwidthController.js';

export {
  selectBestEncoderChain,
  describeEncoder,
  type CaptureBackend,
  type AudioBackend,
  type EncoderImplementation,
  type EncoderCandidate,
  type PlatformCaptureInfo,
} from './media/captureAbstraction.js';

export {
  createInitialMusicBotState,
  formatDurationSec,
  parseMusicCommand,
  type MusicTrackInfo,
  type MusicBotRoomState,
  type ParsedMusicCommand,
} from './media/musicBotCommands.js';

export {
  BASE32_ALPHABET,
  bytesToBase32,
  base32ToBytes,
  generateTotpSecretBase32,
  formatTotpSecretGrouped,
  computeTotpCode,
  verifyTotpCode,
  getTotpSecondsRemaining,
  buildOtpAuthUri,
} from './crypto/totp.js';

export {
  MIN_PASSPHRASE_LENGTH,
  PBKDF2_ITERATIONS,
  RELAY_TAG_WINDOW_SEC,
  GUEST_PASS_URI_PREFIX,
  DEFAULT_GUEST_PASS_TTL_MS,
  DEFAULT_NOSTR_RELAYS,
  generateStrongPassphrase,
  deriveSecretFromPassphrase,
  getRelaySlotIndex,
  deriveRotatingRelayTag,
  deriveRelaySubscriptionTags,
  isGuestPassUri,
  deriveGuestSignalingKeyBytes,
  importGuestSignalingKey,
  computeGuestPassMac,
  verifyGuestPassMac,
  createPermanentGuestPassUri,
  parsePermanentGuestPassUri,
  type PermanentGuestPass,
} from './crypto/permanentRoom.js';

export {
  getPublicKeyHex,
  generateNostrKeypair,
  signBip340Hex,
  verifyBip340Hex,
  createSignedNostrEvent,
  type NostrEvent,
} from './crypto/nostrSchnorr.js';

export {
  isValidRoomToken,
  isValidPeerId,
  isValidDataChannelPayload,
  type BlindSignalingPayload,
  type ClientToServerSignal,
  type ServerToClientSignal,
  type PeerDataChannelPayload,
  type SupernodeTrackDescriptor,
  type SupernodeRoomState,
} from './protocol/messages.js';

export {
  PARLAY_STAT_LABELS,
  type ParlaySport,
  type ParlayStatType,
  type ParlayDirection,
  type ParlayLeg,
  type TrackedParlay,
  type LivePlayerStats,
  type LiveGameSnapshot,
  type ParlayFeedState,
  type LegLiveStatus,
  type LegLiveEvaluation,
  type ParlayLiveEvaluation,
  type ParsedDraftKingsSlip,
} from './parlay/parlayTypes.js';

export {
  parseDraftKingsSlipText,
  dedupeAdjacentParlayLegs,
} from './parlay/draftKingsParser.js';

export {
  normalizePlayerName,
  evaluateParlayLeg,
  evaluateParlay,
  filterLiveGamesForParlays,
} from './parlay/parlayEvaluator.js';
