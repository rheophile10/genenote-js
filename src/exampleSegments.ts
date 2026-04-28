import type { DehydratedCel, FnRegistry } from "plastron/state/index.js";
import type { LambdaMetadata } from "plastron/lambdas/types/lambda.js";

const suggestClothing = (input: unknown): string => {
  const obj = (input ?? {}) as { temp?: unknown; condition?: unknown };
  const temp = obj.temp;
  if (typeof temp !== "number") return "Set weather_temperature (number) to get a suggestion.";
  const cond = typeof obj.condition === "string" ? obj.condition.toLowerCase() : "";
  let base: string;
  if (temp < 0) base = "Heavy coat, hat, gloves";
  else if (temp < 10) base = "Coat and a sweater";
  else if (temp < 18) base = "Light jacket";
  else if (temp < 25) base = "T-shirt and pants";
  else base = "Shorts and a t-shirt";
  if (cond.includes("rain")) return `${base}, plus an umbrella.`;
  if (cond.includes("snow")) return `${base}, plus snow boots.`;
  if (cond.includes("wind")) return `${base}, with a windbreaker.`;
  return `${base}.`;
};

const weatherSegmentCels: Record<string, DehydratedCel> = {
  weather_temperature: {
    key: "weather_temperature",
    segment: "weather",
    name: "Temperature (°C)",
    description: "Current temperature in degrees Celsius.",
    v: 12,
  },
  weather_condition: {
    key: "weather_condition",
    segment: "weather",
    name: "Condition",
    description: "rainy / sunny / snowy / windy / clear / cloudy …",
    v: "cloudy",
  },
};

const clothingSegmentCels: Record<string, DehydratedCel> = {
  clothing_suggestion: {
    key: "clothing_suggestion",
    segment: "clothing",
    name: "What to wear",
    description: "Suggestion based on the weather segment.",
    l: "suggestClothing",
    inputMap: {
      temp: "weather_temperature",
      condition: "weather_condition",
    },
  },
};

export const EXAMPLE_SEGMENT_NAMES = ["weather", "clothing"] as const;

export const EXAMPLE_SEGMENT_NOTES: Record<string, string> = {
  weather: [
    "weather — example input segment.",
    "",
    "Two simple value cels:",
    "  weather_temperature  — number (degrees Celsius)",
    "  weather_condition    — string (e.g. rainy / sunny / snowy)",
    "",
    "Edit either value and press ▶ Play. The clothing segment will recompute",
    "downstream, since clothing_suggestion's inputMap references both.",
    "",
  ].join("\n"),
  clothing: [
    "clothing — example downstream segment.",
    "",
    "Holds a single computed cel:",
    "  clothing_suggestion  — λ suggestClothing(temp, condition) → string",
    "",
    "Reads weather_temperature and weather_condition from the weather",
    "segment. Because of those cross-segment inputs you'll see an edge",
    "from `weather` to `clothing` on the canvas.",
    "",
  ].join("\n"),
};

export const EXAMPLE_SEGMENTS_BY_NAME: Record<string, Record<string, DehydratedCel>> = {
  weather: weatherSegmentCels,
  clothing: clothingSegmentCels,
};

export const exampleLambdas: Record<string, LambdaMetadata> = {
  suggestClothing: {
    key: "suggestClothing",
    description: "Choose clothing based on temperature and weather condition.",
    inputSchema: "object",
    outputSchema: "string",
    arity: 2,
    source: suggestClothing.toString(),
  },
};

export const exampleFnRegistry: FnRegistry = {
  suggestClothing,
};
