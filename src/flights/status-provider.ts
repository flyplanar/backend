import type { StatusProviderId } from './aerodatabox.ts';

export const STATUS_PROVIDER_INFO: Record<StatusProviderId, { name: string; url: string }> = {
  aerodatabox: { name: 'AeroDataBox', url: 'https://aerodatabox.com' },
  flightaware: { name: 'FlightAware', url: 'https://www.flightaware.com' },
  airlabs: { name: 'AirLabs', url: 'https://airlabs.co' },
};
