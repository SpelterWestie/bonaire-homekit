export {
  type ComfortConfig,
  type ComfortInputs,
  type ComfortMode,
  type ComfortOutput,
  type ComfortState,
  DEFAULT_COMFORT_CONFIG,
  type RoomReading,
  initialComfortState,
  roundHalfUp,
  step,
} from './engine.js';
export {
  TWO_ROOM_SCENARIOS,
  type TwoRoomResult,
  type TwoRoomScenario,
  simulateTwoRooms,
} from './thermal.js';
