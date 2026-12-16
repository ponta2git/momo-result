import { vi } from "vitest";

export type FakeMediaTrack = {
  stop: ReturnType<typeof vi.fn>;
  readyState: "live" | "ended";
};

export type MockMediaStream = {
  stream: MediaStream;
  track: FakeMediaTrack;
};

type GetUserMedia = (constraints?: MediaStreamConstraints) => Promise<MediaStream>;

export type GetUserMediaController = {
  getUserMedia: ReturnType<typeof vi.fn<GetUserMedia>>;
  restore: () => void;
};

export function installGetUserMediaMock(implementation: GetUserMedia): GetUserMediaController {
  const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  const getUserMedia = vi.fn<GetUserMedia>(implementation);

  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });

  return {
    getUserMedia,
    restore: () => {
      if (originalMediaDevices) {
        Object.defineProperty(navigator, "mediaDevices", originalMediaDevices);
        return;
      }
      delete (navigator as unknown as Record<string, unknown>)["mediaDevices"];
    },
  };
}

export function createMockMediaStream(): MockMediaStream {
  const track: FakeMediaTrack = {
    stop: vi.fn(() => {
      track.readyState = "ended";
    }),
    readyState: "live",
  };
  const fake: Pick<MediaStream, "getTracks" | "active"> = {
    getTracks: () => [track as unknown as MediaStreamTrack],
    get active() {
      return track.readyState === "live";
    },
  };
  return { stream: fake as MediaStream, track };
}

/** jsdom has no video playback or canvas encoder. The shared teardown restores these spies after unmount. */
export function installCameraSpies() {
  const video = HTMLVideoElement.prototype;
  const play = vi.spyOn(video, "play").mockResolvedValue(undefined);
  const pause = vi.spyOn(video, "pause").mockImplementation(() => undefined);
  let ready = true;
  vi.spyOn(video, "readyState", "get").mockImplementation(() => (ready ? 4 : 0));
  vi.spyOn(video, "videoWidth", "get").mockImplementation(() => (ready ? 640 : 0));
  vi.spyOn(video, "videoHeight", "get").mockImplementation(() => (ready ? 480 : 0));

  const canvas = HTMLCanvasElement.prototype;
  const context = { drawImage: vi.fn() } as unknown as CanvasRenderingContext2D;
  vi.spyOn(canvas, "getContext").mockReturnValue(context);
  const toBlob = vi.spyOn(canvas, "toBlob").mockImplementation((callback) => {
    callback(new Blob(["x"], { type: "image/png" }));
  });

  return {
    play,
    pause,
    toBlob,
    setReady(next: boolean) {
      ready = next;
    },
  };
}

type FetchDouble = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export type FetchCall = [RequestInfo | URL, RequestInit | undefined];
export type FetchMock = ReturnType<typeof vi.fn<FetchDouble>>;

export function installFetchMock(implementation?: FetchDouble): FetchMock {
  const fetchMock = implementation ? vi.fn<FetchDouble>(implementation) : vi.fn<FetchDouble>();
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

export function fetchCallsOf(fetchMock: FetchMock): FetchCall[] {
  return fetchMock.mock.calls.map(([input, init]) => [input, init]);
}

export function installAnchorClickMock(): {
  click: ReturnType<typeof vi.fn<() => void>>;
  clickedAnchors: HTMLAnchorElement[];
} {
  const clickedAnchors: HTMLAnchorElement[] = [];
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clickedAnchors.push(this);
  });
  return { click, clickedAnchors };
}

export type ObjectUrlMock = {
  createObjectURL: ReturnType<typeof vi.fn>;
  revokeObjectURL: ReturnType<typeof vi.fn>;
};

export function installObjectUrlMock(
  options: {
    createObjectURL?: (value: Parameters<typeof URL.createObjectURL>[0]) => string;
    revokeObjectURL?: (url: string) => void;
  } = {},
): ObjectUrlMock {
  const createObjectURL = vi
    .spyOn(URL, "createObjectURL")
    .mockImplementation(options.createObjectURL ?? (() => "blob:test"));
  const revokeObjectURL = vi
    .spyOn(URL, "revokeObjectURL")
    .mockImplementation(options.revokeObjectURL ?? (() => undefined));
  return { createObjectURL, revokeObjectURL };
}

export type MatchMediaController = {
  setMatches: (matches: boolean) => void;
  setReducedMotion: (matches: boolean) => void;
  restore: () => void;
};

export function installMatchMediaController(initialMatches: boolean): MatchMediaController {
  const originalMatchMedia = window.matchMedia;
  let matches = initialMatches;
  let reducedMotion = false;
  const listeners = new Set<{
    listener: (event: MediaQueryListEvent) => void;
    query: string;
  }>();
  const matchesQuery = (query: string) =>
    query.includes("prefers-reduced-motion") ? reducedMotion : matches;

  window.matchMedia = vi.fn((query: string) => {
    const addListener = (listener: (event: MediaQueryListEvent) => void) => {
      listeners.add({ listener, query });
    };
    const removeListener = (listener: (event: MediaQueryListEvent) => void) => {
      for (const entry of listeners) {
        if (entry.listener === listener && entry.query === query) listeners.delete(entry);
      }
    };
    const media: MediaQueryList = {
      addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
        addListener(listener as (event: MediaQueryListEvent) => void);
      },
      addListener: (listener) => {
        addListener(listener as (event: MediaQueryListEvent) => void);
      },
      dispatchEvent: () => true,
      get matches() {
        return matchesQuery(query);
      },
      media: query,
      onchange: null,
      removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
        removeListener(listener as (event: MediaQueryListEvent) => void);
      },
      removeListener: (listener) => {
        removeListener(listener as (event: MediaQueryListEvent) => void);
      },
    };
    return media;
  });

  return {
    restore: () => {
      window.matchMedia = originalMatchMedia;
    },
    setMatches: (next) => {
      matches = next;
      for (const { listener, query } of listeners) {
        if (query.includes("prefers-reduced-motion")) continue;
        listener({ matches, media: query } as MediaQueryListEvent);
      }
    },
    setReducedMotion: (next) => {
      reducedMotion = next;
      for (const { listener, query } of listeners) {
        if (!query.includes("prefers-reduced-motion")) continue;
        listener({ matches: reducedMotion, media: query } as MediaQueryListEvent);
      }
    },
  };
}
