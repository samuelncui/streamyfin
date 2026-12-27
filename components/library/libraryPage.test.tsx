// Spec for app/(auth)/(tabs)/(libraries)/[libraryId].tsx. It lives here rather
// than next to the page because Expo Router turns every file under app/ into a
// route. The TV list and toolbar render through the native component doubles.
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { FlashList } from "@shopify/flash-list";
import {
  onlineManager,
  QueryCache,
  QueryClient,
  type QueryClientConfig,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import type { ReactNode, Ref } from "react";
import { BackHandler, FlatList } from "react-native";
import { toast } from "sonner-native";
import { posterGridColumns } from "@/components/cards/posterGridColumns";
import { TVPadding } from "@/constants/TVSizes";
import { TVOS_TAB_BAR_TOP_INSET } from "@/constants/Values";
import { useTVItemActionModal } from "@/hooks/useTVItemActionModal";
import { useTVLibrarySheet } from "@/hooks/useTVLibrarySheet";
import { apiAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv } from "@/test-utils/mmkv";
import { UnderNativeTabs } from "@/test-utils/nativeTabs";
import { PageFrame } from "@/test-utils/pageFrame";
import { stubReactNative } from "@/test-utils/reactNative";
import {
  FilterByOption,
  FilterByPreferenceAtom,
  filterByAtom,
  filterOwnerAtom,
  genreFilterAtom,
  genrePreferenceAtom,
  matchAllAtom,
  matchAllPreferenceAtom,
  officialRatingPreferenceAtom,
  tagPreferenceAtom,
  tagsFilterAtom,
  yearFilterAtom,
  yearPreferenceAtom,
} from "@/utils/atoms/filters";
import type { TVLibrarySheetState } from "@/utils/atoms/tvLibrarySheet";
import { writeToLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { requestTVFocus } from "@/utils/requestTVFocus";
import { scaleSize } from "@/utils/scaleSize";

let mockTopInset = 0;
let mockListColumns: number | undefined;
let mockFocused = true;
let mockVersion: string | undefined;
const mockOpenSheet = jest.fn<void, [NonNullable<TVLibrarySheetState>]>();
const LANDSCAPE = { width: 1920, height: 1080, scale: 1, fontScale: 1 };
const PORTRAIT = { width: 1080, height: 1920, scale: 1, fontScale: 1 };
let mockWindow = LANDSCAPE;
const mockWindowListeners = new Set<() => void>();
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => {
  const { useSyncExternalStore } = jest.requireActual("react");
  const subscribe = (listener: () => void) => {
    mockWindowListeners.add(listener);
    return () => mockWindowListeners.delete(listener);
  };
  return {
    __esModule: true,
    default: () => useSyncExternalStore(subscribe, () => mockWindow),
  };
});
const turnTo = (window: typeof LANDSCAPE) =>
  act(async () => {
    mockWindow = window;
    for (const listener of mockWindowListeners) listener();
  });
jest.mock("@/constants/TVPosterSizes", () => ({
  useScaledTVPosterSizes: () => ({ poster: 224 }),
}));
jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({
    top: mockTopInset,
    right: 0,
    bottom: 0,
    left: 0,
  }),
}));

afterEach(() => {
  mockTopInset = 0;
  mockListColumns = undefined;
  mockFocused = true;
  mockVersion = undefined;
  mockWindow = LANDSCAPE;
  mockLoadsAtOnce = true;
  filterAnswer = ALL_FILTERS;
  down.clear();
  onlineManager.setOnline(true);
  // What a library remembers of its filters.
  clearMmkv();
  jest.restoreAllMocks();
});

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);

const mockParams: { current: Record<string, unknown> } = { current: {} };
const mockWriteToLog = jest.mocked(writeToLog);

jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual("react");
  return {
    useLocalSearchParams: () => mockParams.current,
    useNavigation: () => ({
      setOptions: () => {},
      getState: () => ({ routes: [] }),
      reset: () => {},
    }),
    useIsFocused: () => mockFocused,
    // Focused on mount, and until a test puts another screen in front.
    useFocusEffect: (effect: () => undefined | (() => void)) =>
      useEffect(() => (mockFocused ? effect() : undefined), [effect]),
  };
});
jest.mock("expo-router/react-navigation", () => ({
  useHeaderHeight: () => 0,
}));
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
}));
// The settings read the session from utils/atoms/api and the page from the
// provider: one pair of atoms serves both, and the real api module would load
// react-native-device-info.
jest.mock("@/utils/atoms/api", () => {
  const { atom } = jest.requireActual("jotai");
  return { apiAtom: atom(null), userAtom: atom({ Id: "user-1" }) };
});
const mockShowModal = jest.fn();
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({ showModal: mockShowModal, hideModal: () => {} }),
}));
// The filter chips stay real, for what they ask for. Their sheet is handed to
// the modal, never rendered here.
jest.mock("@/components/filters/FilterSheetContent", () => ({
  FilterSheetContent: () => null,
}));
// The settings only read its table of bitrates. The component pulls in the
// bottom sheet, which needs the native worklets.
// The list renders its header, where the phone keeps the filter bar, what it
// shows when empty, the title at its top, and its end.
const mockScrollToIndex = jest.fn();
/** Whether a list has drawn its first rows as soon as it has any. */
let mockLoadsAtOnce = true;
jest.mock("@shopify/flash-list", () => {
  const { useEffect, useImperativeHandle } = jest.requireActual("react");
  const { Text } = jest.requireActual("react-native");
  return {
    FlashList: jest.fn(
      ({
        ref,
        data,
        onLoad,
        numColumns,
        ListHeaderComponent,
        ListEmptyComponent,
        ListFooterComponent,
      }: {
        ref?: Ref<unknown>;
        data: { Name?: string }[];
        onLoad?: () => void;
        ListHeaderComponent?: ReactNode;
        ListEmptyComponent?: ReactNode;
        ListFooterComponent?: ReactNode;
        numColumns?: number;
      }) => {
        mockListColumns = numColumns;
        useImperativeHandle(ref, () => ({
          scrollToIndex: mockScrollToIndex,
          scrollToOffset: () => {},
          recomputeViewableItems: () => {},
        }));
        const isDrawn = mockLoadsAtOnce && data.length > 0;
        useEffect(() => {
          if (isDrawn) onLoad?.();
        }, [isDrawn]);
        return (
          <>
            {ListHeaderComponent}
            {ListEmptyComponent}
            <Text>{data[0]?.Name}</Text>
            {ListFooterComponent}
          </>
        );
      },
    ),
  };
});
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => mockVersion,
}));
jest.mock("@/hooks/useRefreshLibraryOnFocus", () => ({
  useRefreshLibraryOnFocus: () => {},
}));
jest.mock("@/hooks/useLibraryPlayQueue", () => ({
  useLibraryPlayQueue: () => ({
    playAll: () => {},
    shuffle: () => {},
    isStarting: false,
  }),
}));
jest.mock("@/hooks/useTVItemActionModal", () => ({
  useTVItemActionModal: jest.fn(() => ({ showItemActions: () => {} })),
}));
jest.mock("@/hooks/useTVLibrarySheet", () => ({
  useTVLibrarySheet: jest.fn(() => ({ openSheet: mockOpenSheet })),
}));
const mockGrid: { current: Record<string, unknown> } = { current: {} };
jest.mock("@/components/cards/useCardGrid", () => ({
  useCardGrid: (options: Record<string, unknown>) => {
    mockGrid.current = options;
    return {
      data: options.items,
      cardWidth: mockWindow.width / 10,
      renderItem: () => null,
      renderEmpty: () => null,
      keyExtractor: () => "",
      rowGap: 0,
      actionSheet: null,
    };
  },
}));
jest.mock("@/components/common/TouchableItemRouter", () => ({
  getItemNavigation: () => ({}),
}));
jest.mock("@/components/common/HeaderButton", () => ({
  HeaderButton: () => null,
}));
// A marker is enough: the sheet's own behaviour has its own tests.
jest.mock("@/components/music/PlaylistOptionsSheet", () => ({
  PlaylistOptionsSheet: ({
    playlist,
  }: {
    playlist: { Id?: string } | null;
  }) => {
    const { Text } = require("react-native");
    return <Text>{`playlist-options:${playlist?.Id}`}</Text>;
  },
}));
jest.mock("@/components/filters/ResetFiltersButton", () => ({
  ResetFiltersButton: () => null,
}));
jest.mock("@/components/library/AlphabetRail", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    AlphabetRail: ({ onSelect }: { onSelect: (letter: string) => void }) =>
      ["N", "T"].map((letter) => (
        <Text key={letter} onPress={() => onSelect(letter)}>
          {letter}
        </Text>
      )),
  };
});
jest.mock("@/components/library/LibraryPlayButtons", () => ({
  LibraryPlayButtons: () => null,
}));
// The labels only: the phone's control is the system's own on iOS.
jest.mock("@/components/library/LibraryTabs", () => {
  const { Text } = jest.requireActual("react-native");
  return {
    LibraryTabs: ({ tabs }: { tabs: string[] }) =>
      tabs.map((tab) => <Text key={tab}>{`library.tabs.${tab}`}</Text>),
  };
});
jest.mock("@/components/tv/TVButton", () => ({
  TVButton: jest.requireActual("react-native").Pressable,
}));
jest.mock("@/components/tv", () => ({ TVFocusablePoster: () => null }));
// A card that can take the focus, and is known by its title to who asks for it.
const CARD_HEIGHT = 430;
jest.mock("@/components/tv/TVPosterCard", () => {
  const { useEffect } = jest.requireActual("react");
  const { Text } = jest.requireActual("react-native");
  return {
    tvPosterCardHeight: () => 430,
    TVPosterCard: ({
      item,
      onPress,
      onFocus,
      refSetter,
    }: {
      item: { Name?: string };
      onPress: () => void;
      onFocus: () => void;
      refSetter?: (card: unknown) => void;
    }) => {
      useEffect(() => {
        refSetter?.(item.Name);
        return () => refSetter?.(null);
      }, [refSetter, item.Name]);
      return (
        <Text onPress={onPress} onFocus={onFocus}>
          {item.Name}
        </Text>
      );
    },
  };
});
jest.mock("@/utils/requestTVFocus", () => ({ requestTVFocus: jest.fn() }));

const LIBRARY_ID = "f137a2dd21bbc1b99aa5c0f6bf02a805";

// What Jellyfin answered in Sentry REACT-NATIVE-EM and EN.
const VALIDATION_PROBLEM = {
  title: "One or more validation errors occurred.",
  status: 400,
  errors: { itemId: ["The value is not valid."] },
};

type LibraryKind = { Type: string; CollectionType?: string };

const MOVIES: LibraryKind = {
  Type: "CollectionFolder",
  CollectionType: "movies",
};

// What `/Playlists/{id}/Items` answers. Only that route names the entries:
// `/Items` lists a video once, without its entry id, on every Jellyfin.
let playlistEntries: { Id: string; PlaylistItemId: string }[] = [];

const ALL_FILTERS = { Genres: ["Drama"], Years: [2021], Tags: ["Family"] };
// What `/Items/Filters` answers; a promise that never settles is still loading.
let filterAnswer: object | Promise<never> = ALL_FILTERS;

// The requests the server answers with a 500.
const down = new Set<"library" | "items">();

/** What the server answers to `GET /Items` for a library of these items. */
const listedItems = (items: { Id: string; Name: string }[], url: string) => {
  const params = new URL(url).searchParams;
  const start = Number(params.get("startIndex"));
  const limit = Number(params.get("limit"));
  const before = params.get("nameLessThan");
  const found = items.filter(({ Name }) => !before || Name < before);
  return {
    Items: found.slice(start, start + limit),
    TotalRecordCount: found.length,
  };
};

const libraryServer = (
  items: { Id: string; Name: string }[] = [],
  library: LibraryKind = MOVIES,
) => {
  const api = makeApi();
  api.mock
    .onGet(/\/Items\/Filters2?\?/)
    .reply(async () => [200, await filterAnswer]);
  api.mock
    .onGet(new RegExp(`/Items/${LIBRARY_ID}\\?`))
    .reply(() =>
      down.has("library")
        ? [500]
        : [200, { Id: LIBRARY_ID, Name: "Films", ...library }],
    );
  api.mock.onGet(/\/Items\/[^/?]+\?/).reply(400, VALIDATION_PROBLEM);
  api.mock
    .onGet(/\/Playlists\/[^/]+\/Items/)
    .reply(() => [200, { Items: playlistEntries }]);
  api.mock.onDelete(/\/Playlists\/[^/]+\/Items/).reply(204);
  api.mock
    .onGet(/\/Items\?/)
    .reply(({ url }) =>
      down.has("items") ? [500] : [200, listedItems(items, url!)],
    );
  return api;
};

const renderLibrary = async (
  libraryId: unknown,
  items: { Id: string; Name: string }[] = [],
  library?: LibraryKind,
  prepare?: (api: ReturnType<typeof makeApi>) => void,
  queries?: NonNullable<QueryClientConfig["defaultOptions"]>["queries"],
  pageWidth?: number,
) => {
  mockParams.current = { libraryId };
  const api = libraryServer(items, library);
  prepare?.(api);
  const errors: Error[] = [];
  // No retry, and nothing collected: either keeps Jest from exiting.
  const client = new QueryClient({
    queryCache: new QueryCache({ onError: (error) => errors.push(error) }),
    defaultOptions: {
      queries: {
        gcTime: Number.POSITIVE_INFINITY,
        retry: false,
        ...queries,
      },
      mutations: { gcTime: Number.POSITIVE_INFINITY },
    },
  });
  const store = createStore();
  store.set(apiAtom, api as never);
  // Required here so the platform each test sets is the one the page sees.
  const LibraryPage =
    require("@/app/(auth)/(tabs)/(libraries)/[libraryId]").default;
  await render(
    <QueryClientProvider client={client}>
      <JotaiProvider store={store}>
        {pageWidth ? (
          <PageFrame width={pageWidth} height={1080}>
            <LibraryPage />
          </PageFrame>
        ) : (
          <LibraryPage />
        )}
      </JotaiProvider>
    </QueryClientProvider>,
    { wrapper: UnderNativeTabs },
  );
  // Lets the queries started on mount, and the ones they unlock, settle.
  await act(async () => {});
  await act(async () => {});
  return {
    api,
    client,
    store,
    requested: api.mock.history.get.map((get) => get.url),
    errors,
  };
};

describe.each([
  ["phone", false],
  ["TV", true],
])("on a %s", (_platform, isTV) => {
  beforeEach(() => stubReactNative({ OS: "android", isTV }));

  test("loads genres, years and tags in one request", async () => {
    const { api } = await renderLibrary(LIBRARY_ID, shows(1));
    await screen.findByText(isTV ? "Show 1" : "library.filters.genres");
    // Official ratings use the same endpoint with an item type filter.
    const requests = api.mock.history.get.filter(({ url }) => {
      const { pathname, searchParams } = new URL(url!);
      return (
        pathname === "/Items/Filters" && !searchParams.has("includeItemTypes")
      );
    });
    expect(requests).toHaveLength(1);
  });

  test.each([
    // Offered by a Movies library, so a saved choice keeps working.
    ["PremiereDate", "PremiereDate"],
    // Not offered there: the grid falls back to the name.
    ["Studio", "SortName"],
  ])("sends a sort saved as %s as %s", async (saved, sent) => {
    const preference = JSON.stringify({ [LIBRARY_ID]: saved });
    storage.set("sortByPreference", preference);
    const { api } = await renderLibrary(LIBRARY_ID, shows(1));
    await screen.findByText(isTV ? "Show 1" : "library.filters.genres");

    const requests = api.mock.history.get
      .map(({ url }) => new URL(url!))
      .filter(({ pathname }) => pathname === "/Items");
    expect(requests.at(-1)?.searchParams.getAll("sortBy")[0]).toBe(sent);
    // The saved choice itself is left alone.
    expect(storage.getString("sortByPreference")).toBe(preference);
  });

  // Sentry REACT-NATIVE-EM and EN: the music notification's link reached this
  // route as the library "notification.click", which was asked for as an item,
  // then as the parent of the filters.
  test("asks the server for nothing when the library id is not one", async () => {
    const { requested, errors } = await renderLibrary("notification.click");

    expect(requested).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("says the screen does not exist instead", async () => {
    await renderLibrary("notification.click");

    expect(screen.getByText("not_found.title")).toBeTruthy();
  });

  test.each(["items", "library"] as const)(
    "says the list could not be loaded when the %s request fails, and Retry loads it",
    async (request) => {
      down.add(request);
      await renderLibrary(LIBRARY_ID, shows(1));

      expect(
        await screen.findByText("common.something_went_wrong"),
      ).toBeTruthy();
      expect(screen.queryByText("library.no_results")).toBeNull();

      down.clear();
      await fireEvent.press(screen.getByText("home.retry"));

      // The phone's stand-in list shows the title at its top only.
      expect(await screen.findByText("Show 1")).toBeTruthy();
      expect(screen.queryByText("common.something_went_wrong")).toBeNull();
    },
  );

  // The counts behind the tabs fail along with the first page.
  test("brings the library's tabs back with Retry", async () => {
    mockVersion = "12.0.0";
    down.add("items");
    await renderLibrary(LIBRARY_ID, shows(1));
    await screen.findByText("common.something_went_wrong");
    expect(screen.queryByText("library.tabs.collections")).toBeNull();

    down.clear();
    await fireEvent.press(screen.getByText("home.retry"));

    expect(await screen.findByText("Show 1")).toBeTruthy();
    expect(await screen.findByText("library.tabs.collections")).toBeTruthy();
  });

  // Offline, React Query pauses the retries: the query never turns failed.
  test("does not call a list empty while its retries are paused", async () => {
    down.add("items");
    onlineManager.setOnline(false);
    const { client } = await renderLibrary(
      LIBRARY_ID,
      shows(1),
      undefined,
      undefined,
      { networkMode: "offlineFirst", retry: 1, retryDelay: 0 },
    );

    // Waited for on screen: the cache changes before the page renders it.
    expect(await screen.findByText("common.something_went_wrong")).toBeTruthy();
    expect(screen.queryByText("library.no_results")).toBeNull();
    expect(
      client.getQueryCache().findAll({
        queryKey: ["library-items"],
        fetchStatus: "paused",
      }),
    ).not.toHaveLength(0);
  });

  test("says a library with nothing in it has no results", async () => {
    await renderLibrary(LIBRARY_ID);

    expect(await screen.findByText("library.no_results")).toBeTruthy();
    expect(screen.queryByText("common.something_went_wrong")).toBeNull();
  });

  test("still asks for a library named by its id", async () => {
    const { requested, errors } = await renderLibrary(LIBRARY_ID);

    // The TV asks for its filters alongside the library, not after it.
    expect(requested).toContainEqual(
      expect.stringContaining(`/Items/${LIBRARY_ID}?`),
    );
    expect(errors).toEqual([]);
  });
});

test("logs what the refused id looked like, never the id itself", async () => {
  stubReactNative({ OS: "android" });
  await renderLibrary("notification.click");

  expect(mockWriteToLog).toHaveBeenCalledTimes(1);
  const [level, message] = mockWriteToLog.mock.calls[0];
  expect(level).toBe("WARN");
  expect(message).toContain("libraryId (string of length 18)");
  expect(message).not.toContain("notification.click");
});

// A param repeated in a url reaches the screen as an array.
test("asks for nothing when the library id arrives as a list", async () => {
  stubReactNative({ OS: "android" });
  const { requested } = await renderLibrary([LIBRARY_ID, LIBRARY_ID]);

  expect(requested).toEqual([]);
});

const libraryList = () => {
  const lists = screen.container.queryAll(
    (node) => node.type === "RCTScrollView" && !node.props.horizontal,
  );
  expect(lists).toHaveLength(1);
  return lists[0];
};

const shows = (total: number) =>
  Array.from({ length: total }, (_, index) => ({
    Id: `show-${index + 1}`,
    Name: `Show ${index + 1}`,
  }));

test("counts its columns on the page when the window is wider", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  mockWindow = { ...LANDSCAPE, width: 1210 };
  await renderLibrary(
    LIBRARY_ID,
    shows(1),
    undefined,
    undefined,
    undefined,
    800,
  );

  await waitFor(() => expect(mockListColumns).toBe(posterGridColumns(800)));
});

test("renders the phone filter header without mounting TV sheets", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  await renderLibrary(LIBRARY_ID);
  expect(await screen.findByText("library.filters.genres")).toBeTruthy();
  expect(useTVLibrarySheet).not.toHaveBeenCalled();
  expect(useTVItemActionModal).not.toHaveBeenCalled();
});

// The list applies as it closes, with the setter of the render that opened it.
test.each([
  ["genres", genrePreferenceAtom, ["Drama", "Comedy"]],
  ["years", yearPreferenceAtom, ["2021", "2022"]],
  ["tags", tagPreferenceAtom, ["Family", "Space"]],
] as const)(
  "asks for several %s, next to what other libraries saved meanwhile",
  async (filter, preferenceAtom, picks) => {
    stubReactNative({ OS: "ios", isTV: false });
    const { api, store } = await renderLibrary(LIBRARY_ID);
    await fireEvent.press(await screen.findByText(`library.filters.${filter}`));
    const list = mockShowModal.mock.lastCall?.[0].props;
    expect(list.multiple).toBe(true);

    await act(async () => store.set(preferenceAtom, { other: ["Saved"] }));
    api.mock.resetHistory();
    await act(async () => list.set([...picks]));

    expect(store.get(preferenceAtom)).toEqual({
      other: ["Saved"],
      [LIBRARY_ID]: picks,
    });
    const asked = api.mock.history.get
      .map(({ url }) => new URL(url!))
      .filter(({ pathname }) => pathname === "/Items")
      .map(({ searchParams }) => searchParams.getAll(filter));
    expect(asked).toEqual([picks]);
  },
);

// The server stops listing a genre once its last item is gone, but the library
// still filters on it: picks add up, so it has to be there to be taken back.
test.each([
  ["genres", genrePreferenceAtom, "Western", ["Western", "Drama"]],
  ["years", yearPreferenceAtom, "1950", ["1950", "2021"]],
  ["tags", tagPreferenceAtom, "Gone", ["Gone", "Family"]],
] as const)(
  "offers a saved pick the server no longer lists among the %s",
  async (filter, preferenceAtom, gone, offered) => {
    stubReactNative({ OS: "ios", isTV: false });
    const { store } = await renderLibrary(LIBRARY_ID);
    await act(async () => store.set(preferenceAtom, { [LIBRARY_ID]: [gone] }));
    await fireEvent.press(await screen.findByText(`library.filters.${filter}`));

    const list = mockShowModal.mock.lastCall?.[0].props;
    expect(list.initialValues()).toEqual([gone]);
    expect([...list.data].sort()).toEqual([...offered].sort());
  },
);

describe.each([
  ["genres", "Genres", genrePreferenceAtom, "Western"],
  ["years", "Years", yearPreferenceAtom, "1950"],
  ["tags", "Tags", tagPreferenceAtom, "Gone"],
] as const)("with no %s left on the server", (filter, field, atom, gone) => {
  const openPhoneList = async () => {
    stubReactNative({ OS: "ios", isTV: false });
    const { store } = await renderLibrary(LIBRARY_ID);
    await act(async () => store.set(atom, { [LIBRARY_ID]: [gone] }));
    mockShowModal.mockClear();
    await fireEvent.press(await screen.findByText(`library.filters.${filter}`));
  };

  test("still offers a saved pick on the phone", async () => {
    filterAnswer = { ...ALL_FILTERS, [field]: [] };
    await openPhoneList();

    expect(mockShowModal.mock.lastCall?.[0].props.data).toEqual([gone]);
  });

  // A list opened now would never show what the server is about to name.
  test("waits for the server before opening the phone list", async () => {
    filterAnswer = new Promise(() => {});
    await openPhoneList();

    expect(mockShowModal).not.toHaveBeenCalled();
  });

  test("still offers a saved pick on TV", async () => {
    stubReactNative({ OS: "android", isTV: true });
    filterAnswer = { ...ALL_FILTERS, [field]: [] };
    const { store } = await renderLibrary(LIBRARY_ID, shows(1));
    await act(async () => store.set(atom, { [LIBRARY_ID]: [gone] }));
    await screen.findByText("Show 1");
    await fireEvent.press(screen.getByText("library.filters.title_count"));

    const group = mockOpenSheet.mock.lastCall?.[0].groups.find(
      ({ key }) => key === filter,
    );
    expect(group?.summary).toBe(gone);
    expect(group?.options).toContainEqual(
      expect.objectContaining({ value: gone, selected: true }),
    );
  });
});

// The list is drawn over the app, so it is still open when a link or a
// notification brings another library or a collection to the front.
test.each([
  ["genres", genreFilterAtom, genrePreferenceAtom, ["Drama"]],
  ["years", yearFilterAtom, yearPreferenceAtom, ["2021"]],
  ["tags", tagsFilterAtom, tagPreferenceAtom, ["Family"]],
] as const)(
  "saves the %s of a list that closes over another screen, and leaves that one alone",
  async (filter, filterAtom, preferenceAtom, picks) => {
    stubReactNative({ OS: "ios", isTV: false });
    const { store } = await renderLibrary(LIBRARY_ID);
    await fireEvent.press(await screen.findByText(`library.filters.${filter}`));
    const list = mockShowModal.mock.lastCall?.[0].props;
    // On the other list, so that the one that closes would show if it came on.
    const theirMode = filter === "tags" ? "genres" : "tags";

    mockFocused = false;
    await act(async () => {
      store.set(filterOwnerAtom, "other");
      store.set(filterAtom, ["Theirs"]);
      store.set(matchAllAtom, [theirMode]);
    });
    await act(async () => list.set([...picks], true));

    expect(store.get(filterAtom)).toEqual(["Theirs"]);
    expect(store.get(matchAllAtom)).toEqual([theirMode]);
    expect(store.get(preferenceAtom)[LIBRARY_ID]).toEqual(picks);
  },
);

/** The requests for items, those that only count them among them. */
const itemRequests = (api: ReturnType<typeof makeApi>) =>
  api.mock.history.get
    .map(({ url }) => new URL(url!))
    .filter(({ pathname }) => pathname === "/Items")
    .map(({ searchParams }) => searchParams);

/** Three shows, of which the first and the last have both genres. */
const genreShows = () =>
  shows(3).map((show, index) => ({
    ...show,
    Genres: index === 1 ? ["Drama"] : ["Drama", "Comedy"],
  }));

test("asks once for a phone list's picks and how they combine", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  const { api, client, store } = await renderLibrary(LIBRARY_ID, genreShows());
  await fireEvent.press(await screen.findByText("library.filters.genres"));
  const list = mockShowModal.mock.lastCall?.[0].props;
  expect(list.matchAll()).toBe(false);
  await act(async () => store.set(matchAllPreferenceAtom, { other: ["tags"] }));

  api.mock.resetHistory();
  await act(async () => list.onMatchAllDraft(["Drama", "Comedy"]));
  await waitFor(() => expect(itemRequests(api)).toHaveLength(2));
  expect(itemRequests(api).map((params) => params.get("limit"))).toEqual([
    "0",
    "0",
  ]);

  api.mock.resetHistory();
  await act(async () => list.set(["Drama", "Comedy"], true));
  const listed = () =>
    itemRequests(api).filter((params) => params.get("limit") !== "0");
  await waitFor(() => expect(listed()).toHaveLength(1));
  await waitFor(() => expect(client.isFetching()).toBe(0));

  // The counts of the picks are reused; only that of both at once is new.
  expect(itemRequests(api)).toHaveLength(2);
  expect(listed()).toHaveLength(1);
  const [request] = listed();
  expect(request.getAll("genres")).toHaveLength(1);
  expect(request.getAll("fields")).toContain("Genres");
  expect(store.get(matchAllPreferenceAtom)).toEqual({
    other: ["tags"],
    [LIBRARY_ID]: ["genres"],
  });
});

/** Some titles for each letter: A1, A2, B1 and so on. */
const lettered = (each = 2) =>
  [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].flatMap((letter) =>
    Array.from({ length: each }, (_, index) => {
      const Name = `${letter}${index + 1}`;
      return { Id: Name, Name };
    }),
  );

test("opens the phone list at the place a letter has in it", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  mockVersion = "10.11.3";
  const movies = lettered();
  await renderLibrary(LIBRARY_ID, movies);
  const list = () => jest.mocked(FlashList<unknown>).mock.lastCall![0];
  await waitFor(() => expect(list().data).toHaveLength(52));
  expect(mockScrollToIndex).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByText("N"));
  await waitFor(() =>
    expect(mockScrollToIndex).toHaveBeenCalledWith(
      expect.objectContaining({ index: 26 }),
    ),
  );

  expect(list().data).toHaveLength(52);
  expect(list().data?.[26]).toMatchObject({ Name: "N1" });
  await waitFor(() => expect(list().data?.[25]).toMatchObject({ Name: "M2" }));
});

// Name, A to Z stands in for a sort the library does not offer. The letters go
// by what is on the screen, not by the order the other sort was saved with.
test("counts to a letter in the order shown in place of the saved one", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  mockVersion = "10.11.3";
  storage.set("sortByPreference", JSON.stringify({ [LIBRARY_ID]: "Studio" }));
  storage.set(
    "sortOrderPreference",
    JSON.stringify({ [LIBRARY_ID]: "Descending" }),
  );
  await renderLibrary(LIBRARY_ID, lettered());
  const list = () => jest.mocked(FlashList<unknown>).mock.lastCall![0];
  await waitFor(() => expect(list().data).toHaveLength(52));

  await fireEvent.press(screen.getByText("N"));

  await waitFor(() =>
    expect(mockScrollToIndex).toHaveBeenCalledWith(
      expect.objectContaining({ index: 26 }),
    ),
  );
});

// A list that moved any sooner would do so on the titles it is leaving.
test("opens the phone list at the letter after a jump back", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  mockVersion = "10.11.3";
  const movies = lettered();
  const { api } = await renderLibrary(LIBRARY_ID, movies);
  const list = () => jest.mocked(FlashList<unknown>).mock.lastCall![0];
  const lastPlace = () => mockScrollToIndex.mock.lastCall?.[0].index;
  await waitFor(() => expect(list().data).toHaveLength(52));

  await fireEvent.press(screen.getByText("T"));
  await waitFor(() => expect(lastPlace()).toBe(38));

  let land!: () => void;
  const landing = new Promise<void>((resolve) => {
    land = resolve;
  });
  api.mock.onGet(/\/Items\?/).reply(async ({ url }) => {
    await landing;
    return [200, listedItems(movies, url!)];
  });
  await fireEvent.press(screen.getByText("N"));
  // The list being left stays up until the new one is there.
  expect(mockScrollToIndex).toHaveBeenCalledTimes(1);
  expect(list().data?.[38]).toMatchObject({ Name: "T1" });
  await act(async () => land());
  await waitFor(() => expect(lastPlace()).toBe(26));
  expect(list().data?.[26]).toMatchObject({ Name: "N1" });
});

// Turned, the list starts over, and shows its top before it can be sent on.
test("goes back to the letter when the phone is turned", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  mockVersion = "10.11.3";
  await renderLibrary(LIBRARY_ID, lettered(9));
  const list = () => jest.mocked(FlashList<unknown>).mock.lastCall![0];
  const lastPlace = () => mockScrollToIndex.mock.lastCall?.[0].index;
  await waitFor(() => expect(list().data).toHaveLength(234));
  await fireEvent.press(screen.getByText("N"));
  await waitFor(() => expect(lastPlace()).toBe(117));
  await waitFor(() => expect(list().data?.[116]).toMatchObject({ Name: "M9" }));

  mockScrollToIndex.mockClear();
  mockLoadsAtOnce = false;
  await turnTo(PORTRAIT);
  const top = Array.from({ length: 12 }, (_, index) => ({
    index,
    item: null,
    key: String(index),
    isViewable: true,
    timestamp: 0,
  }));
  await act(async () =>
    list().onViewableItemsChanged?.({ viewableItems: top, changed: top }),
  );
  expect(mockScrollToIndex).not.toHaveBeenCalled();

  await act(async () => list().onLoad?.({ elapsedTimeInMs: 0 }));
  expect(lastPlace()).toBe(117);
  expect(list().data?.[117]).toMatchObject({ Name: "N1" });

  // The insets come after the window, and make the cards narrower: what the
  // list has worked out with the rows it measured first is of no use.
  mockScrollToIndex.mockClear();
  await turnTo({ ...PORTRAIT, width: PORTRAIT.width - 80 });
  expect(list().data).toHaveLength(36);
  expect(mockScrollToIndex).not.toHaveBeenCalled();
  await act(async () => list().onLoad?.({ elapsedTimeInMs: 0 }));
  expect(list().data).toHaveLength(234);
  expect(lastPlace()).toBe(117);
});

// A window that gets narrower without being turned, as in a split view.
test("starts the phone list over when its columns change", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  mockVersion = "10.11.3";
  await turnTo({ ...PORTRAIT, width: 1080 });
  await renderLibrary(LIBRARY_ID, lettered(9));
  const list = () => jest.mocked(FlashList<unknown>).mock.lastCall![0];
  await waitFor(() => expect(list().data).toHaveLength(234));
  const columns = list().numColumns;
  await fireEvent.press(screen.getByText("N"));
  await waitFor(() => expect(mockScrollToIndex).toHaveBeenCalledTimes(1));

  mockLoadsAtOnce = false;
  await turnTo({ ...PORTRAIT, width: 540 });
  expect(list().numColumns).not.toBe(columns);
  // Its rows are measured again before it is sent to where it was.
  expect(list().data).toHaveLength(36);
  await act(async () => list().onLoad?.({ elapsedTimeInMs: 0 }));
  expect(mockScrollToIndex).toHaveBeenCalledTimes(2);
  expect(mockScrollToIndex.mock.lastCall?.[0].index).toBe(117);
});

test("offers to try again when the phone list cannot read on", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  mockVersion = "10.11.3";
  const { api } = await renderLibrary(LIBRARY_ID, lettered(9));
  const list = () => jest.mocked(FlashList<unknown>).mock.lastCall![0];
  await waitFor(() => expect(list().data).toHaveLength(234));
  expect(toast.error).not.toHaveBeenCalled();

  answerPages(api, lettered(9), failFirst);
  await fireEvent.press(screen.getByText("N"));
  await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
  expect(mockScrollToIndex).not.toHaveBeenCalled();

  const { action } = jest.mocked(toast.error).mock.lastCall![1] as {
    action: { label: string; onClick: () => void };
  };
  expect(action.label).toBe("home.retry");
  expect(toast.dismiss).not.toHaveBeenCalled();
  await act(async () => action.onClick());
  await waitFor(() =>
    expect(mockScrollToIndex.mock.lastCall?.[0].index).toBe(117),
  );
  expect(toast.error).toHaveBeenCalledTimes(1);
  expect(toast.dismiss).toHaveBeenCalledWith("library-grid");
});

// The message leaves by itself, and a list that fits the screen cannot be
// scrolled to ask again.
test("keeps a button to try again at the end of a phone list that cannot read on", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  mockVersion = "10.11.3";
  const { api } = await renderLibrary(LIBRARY_ID, lettered());
  const list = () => jest.mocked(FlashList<unknown>).mock.lastCall![0];
  await waitFor(() => expect(list().data).toHaveLength(52));
  expect(screen.queryByText("home.retry")).toBeNull();

  answerPages(api, lettered(), failFirst);
  const last = { index: 51, item: null, key: "51", isViewable: true };
  await act(async () =>
    list().onViewableItemsChanged?.({
      viewableItems: [{ ...last, timestamp: 0 }],
      changed: [],
    }),
  );
  await fireEvent.press(await screen.findByText("home.retry"));

  await waitFor(() => expect(list().data?.[51]).toMatchObject({ Name: "Z2" }));
  expect(screen.queryByText("home.retry")).toBeNull();
});

test("tells of a phone list that cannot read on only while it is seen", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  mockVersion = "10.11.3";
  const { api } = await renderLibrary(LIBRARY_ID, lettered(9));
  const list = () => jest.mocked(FlashList<unknown>).mock.lastCall![0];
  await waitFor(() => expect(list().data).toHaveLength(234));
  const setFocused = (isFocused: boolean) => {
    mockFocused = isFocused;
    // Any render will do, and a window of the same size changes nothing else.
    return turnTo({ ...mockWindow });
  };
  let fail!: () => void;
  const pending = new Promise<void>((_, reject) => {
    fail = () => reject(new Error("unavailable"));
  });
  const starts = answerPages(api, lettered(9), () => pending);
  await fireEvent.press(screen.getByText("N"));
  await waitFor(() => expect(starts.length).toBeGreaterThan(0));

  await setFocused(false);
  await act(async () => fail());
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(toast.error).not.toHaveBeenCalled();

  await setFocused(true);
  expect(toast.error).toHaveBeenCalledTimes(1);
  expect(toast.dismiss).not.toHaveBeenCalled();

  await setFocused(false);
  expect(toast.dismiss).toHaveBeenCalledWith("library-grid");
});

// Looking for the first match can take seconds, and changing the picks is the
// way out.
test("keeps the phone filters while a list is on its way", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  const { api, store } = await renderLibrary(LIBRARY_ID, genreShows());
  api.mock.onGet(/\/Items\?/).reply(() => new Promise(() => {}));
  await act(async () => {
    store.set(genreFilterAtom, ["Drama", "Comedy"]);
    store.set(matchAllAtom, ["genres"]);
  });

  expect(screen.getByText("library.filters.genres")).toBeTruthy();
  expect(screen.queryByText("library.no_results")).toBeNull();
});

/** A group of the TV sheet that was opened last. */
const sheetGroup = (key: string) =>
  mockOpenSheet.mock.lastCall?.[0].groups.find((group) => group.key === key);

test("matches all the genres of a TV library from the card after all", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  createStore().set(genrePreferenceAtom, { [LIBRARY_ID]: ["Drama", "Comedy"] });
  const { store } = await renderLibrary(LIBRARY_ID, genreShows());
  await screen.findByText("Show 2");

  await fireEvent.press(screen.getByText("library.filters.title_count"));
  const settings = sheetGroup("genres")?.settings;
  expect(settings).toEqual([
    expect.objectContaining({ key: "all", selected: false }),
    expect.objectContaining({ key: "matchAll", selected: false }),
  ]);
  await act(async () => settings?.[1].onSelect());

  await waitFor(() => expect(screen.queryByText("Show 2")).toBeNull());
  expect(await screen.findByText("Show 1")).toBeTruthy();
  expect(screen.getByText("Show 3")).toBeTruthy();
  expect(screen.queryByText("Show 2")).toBeNull();
  expect(store.get(matchAllPreferenceAtom)).toEqual({
    [LIBRARY_ID]: ["genres"],
  });
});

// The server can name a genre or a rating anything, the app's own names for the
// cards in front of them included.
const NAMES_OF_CARDS = ["__all__", "__match_all__", "matchAll"];

test.each(NAMES_OF_CARDS)(
  "picks a TV genre named %s like any other",
  async (name) => {
    stubReactNative({ OS: "android", isTV: true });
    const { api, client, store } = await renderLibrary(LIBRARY_ID, shows(1));
    await screen.findByText("Show 1");
    api.mock
      .onGet(/\/Items\/Filters2?\?/)
      .reply(200, { Genres: ["Drama", name] });
    await act(async () => client.invalidateQueries({ queryKey: ["filters"] }));

    await fireEvent.press(screen.getByText("library.filters.title"));
    await act(async () => sheetGroup("genres")?.onSelect(name));

    expect(store.get(genreFilterAtom)).toEqual([name]);
    expect(store.get(matchAllAtom)).toEqual([]);
    expect(
      await screen.findByText(`library.filters.genres: ${name}`),
    ).toBeTruthy();
  },
);

test.each(NAMES_OF_CARDS)(
  "shows a TV library's rating named %s in the toolbar",
  async (name) => {
    stubReactNative({ OS: "android", isTV: true });
    createStore().set(officialRatingPreferenceAtom, { [LIBRARY_ID]: [name] });
    await renderLibrary(LIBRARY_ID, shows(1));

    expect(
      await screen.findByText(`library.filters.official_ratings: ${name}`),
    ).toBeTruthy();
  },
);

// Joined with commas, the two selections read the same.
test("drops a genre's titles for two genres that spell its name", async () => {
  stubReactNative({ OS: "android", isTV: true });
  createStore().set(genrePreferenceAtom, {
    [LIBRARY_ID]: ["Action,Adventure"],
  });
  const { api, store } = await renderLibrary(LIBRARY_ID, shows(1));
  await screen.findByText("Show 1");

  api.mock.resetHistory();
  api.mock.onGet(/\/Items\?/).reply(500);
  await act(async () => store.set(genreFilterAtom, ["Action", "Adventure"]));

  await waitFor(() =>
    expect(itemRequests(api).at(-1)?.getAll("genres")).toEqual([
      "Action",
      "Adventure",
    ]),
  );
  expect(screen.queryByText("Show 1")).toBeNull();
});

// The page puts back what is saved each time it regains the focus.
test("forgets what a TV library is filtered by with the card for all", async () => {
  stubReactNative({ OS: "android", isTV: true });
  createStore().set(FilterByPreferenceAtom, {
    [LIBRARY_ID]: FilterByOption.IsUnplayed,
  });
  const { store } = await renderLibrary(LIBRARY_ID, shows(1));
  await screen.findByText("Show 1");
  expect(store.get(filterByAtom)).toEqual([FilterByOption.IsUnplayed]);

  await fireEvent.press(screen.getByText("library.filters.title_count"));
  await act(async () => sheetGroup("filterBy")?.settings?.[0].onSelect());

  expect(store.get(filterByAtom)).toEqual([]);
  expect(store.get(FilterByPreferenceAtom)[LIBRARY_ID]).toBeUndefined();
});

test("opens a library the way its picks were last combined", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  const saved = createStore();
  saved.set(genrePreferenceAtom, { [LIBRARY_ID]: ["Drama", "Comedy"] });
  saved.set(matchAllPreferenceAtom, { [LIBRARY_ID]: ["genres"] });

  const { api } = await renderLibrary(LIBRARY_ID, genreShows());

  await waitFor(() =>
    expect(
      itemRequests(api).some((params) =>
        params.getAll("fields").includes("Genres"),
      ),
    ).toBe(true),
  );
  expect(await screen.findByText("Show 3")).toBeTruthy();
  expect(screen.queryByText("Show 2")).toBeNull();
});

test.each([
  ["10.11.11", false],
  ["12.4.0", true],
])(
  "on Jellyfin %s, Sci-Fi finds what says Sci Fi: %s",
  async (version, found) => {
    stubReactNative({ OS: "ios", isTV: true });
    mockVersion = version;
    const saved = createStore();
    saved.set(genrePreferenceAtom, { [LIBRARY_ID]: ["Drama", "Sci-Fi"] });
    saved.set(matchAllPreferenceAtom, { [LIBRARY_ID]: ["genres"] });
    const spellings = ["Sci-Fi", "Sci Fi"];

    await renderLibrary(
      LIBRARY_ID,
      shows(2).map((show, index) => ({
        ...show,
        Genres: ["Drama", spellings[index]],
      })),
    );

    expect(await screen.findByText("Show 1")).toBeTruthy();
    expect(!!screen.queryByText("Show 2")).toBe(found);
  },
);

test("mounts the playlist options sheet behind a video playlist's More button", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  await renderLibrary(LIBRARY_ID, [], { Type: "Playlist" });
  expect(
    await screen.findByText(`playlist-options:${LIBRARY_ID}`),
  ).toBeTruthy();
});

test("offers no sort order on a playlist that keeps its own order", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  await renderLibrary(LIBRARY_ID, [], { Type: "Playlist" });
  expect(await screen.findByText("library.filters.sort_by")).toBeTruthy();
  expect(screen.queryByText("library.filters.sort_order")).toBeNull();
});

test("offers the sort order on an ordinary library", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  await renderLibrary(LIBRARY_ID);
  expect(await screen.findByText("library.filters.sort_order")).toBeTruthy();
});

describe("an opened playlist", () => {
  const FILM = { Id: "film", Name: "Film" };
  const OTHER = { Id: "other", Name: "Other" };

  beforeEach(() => {
    jest.clearAllMocks();
    stubReactNative({ OS: "ios", isTV: false });
  });

  const openPlaylist = async (entries: typeof playlistEntries) => {
    playlistEntries = entries;
    const { api } = await renderLibrary(LIBRARY_ID, [FILM, OTHER], {
      Type: "Playlist",
    });
    await waitFor(() => expect(mockGrid.current.items).toHaveLength(2));
    const removeFilm = async () => {
      const { items, onRemoveFromPlaylist } = mockGrid.current as {
        items: BaseItemDto[];
        onRemoveFromPlaylist: (item: BaseItemDto) => unknown;
      };
      await act(async () => onRemoveFromPlaylist(items[0]));
    };
    const removedIds = () =>
      api.mock.history.delete.flatMap(({ url }) =>
        new URL(url!).searchParams.getAll("entryIds"),
      );
    return { api, removeFilm, removedIds };
  };

  test("asks once for its videos, in its own order and not by collection", async () => {
    const { api } = await openPlaylist([]);
    const lists = api.mock.history.get
      .map(({ url }) => new URL(url!))
      .filter(({ pathname }) => pathname !== `/Items/${LIBRARY_ID}`)
      .filter(({ pathname }) => !pathname.startsWith("/Items/Filters"));

    expect(lists.map(({ pathname }) => pathname)).toEqual(["/Items"]);
    expect(lists[0].searchParams.has("sortBy")).toBe(false);
    expect(lists[0].searchParams.get("recursive")).toBe("false");
    expect(lists[0].searchParams.get("collapseBoxSetItems")).toBe("false");
  });

  test("removes a video and says so", async () => {
    const { removeFilm, removedIds } = await openPlaylist([
      { Id: "film", PlaylistItemId: "film" },
      { Id: "other", PlaylistItemId: "other" },
    ]);
    await removeFilm();

    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(removedIds()).toEqual(["film"]);
  });

  // The entry ids of Jellyfin 10.10.0 and 10.10.1. Later versions use the media
  // id, and take every copy of the video out at once.
  test("removes each entry of a video by its own id", async () => {
    const { removeFilm, removedIds } = await openPlaylist([
      { Id: "film", PlaylistItemId: "E1" },
      { Id: "other", PlaylistItemId: "E2" },
      { Id: "film", PlaylistItemId: "E3" },
    ]);
    await removeFilm();

    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
    expect(removedIds()).toEqual(["E1", "E3"]);
  });

  test("says it failed when the playlist no longer holds the video", async () => {
    const { api, removeFilm, removedIds } = await openPlaylist([
      { Id: "film", PlaylistItemId: "film" },
      { Id: "other", PlaylistItemId: "other" },
    ]);
    // Someone else takes it out while the page is open.
    playlistEntries = [{ Id: "other", PlaylistItemId: "other" }];
    const before = api.mock.history.get.length;
    await removeFilm();

    expect(toast.error).toHaveBeenCalledWith(
      "music.playlists.failed_to_remove",
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(removedIds()).toEqual([]);
    // And the grid is read again, to show the playlist as it is.
    await waitFor(() =>
      expect(
        api.mock.history.get
          .slice(before)
          .some(({ url }) => new URL(url!).pathname === "/Items"),
      ).toBe(true),
    );
  });
});

test("mounts no playlist options sheet on an ordinary library", async () => {
  stubReactNative({ OS: "ios", isTV: false });
  await renderLibrary(LIBRARY_ID);
  expect(await screen.findByText("library.filters.genres")).toBeTruthy();
  expect(screen.queryByText(/playlist-options:/)).toBeNull();
});

test.each(["ios", "android"] as const)(
  "virtualizes rows below a scrolling toolbar on %s TV",
  async (OS) => {
    stubReactNative({ OS, isTV: true });
    await renderLibrary(LIBRARY_ID, shows(36));
    await screen.findByText("Show 1");
    const list = libraryList();
    expect(list.props.data).toHaveLength(6);
    expect(list.props.keyExtractor(list.props.data[0], 0)).toBe("0");
    expect(list.props.ListHeaderComponent).toBeTruthy();
    expect(within(list).getByText("Films")).toBeTruthy();
    expect(within(list).getByText("library.sort")).toBeTruthy();
    expect(list.props.removeClippedSubviews).toBe(false);
    expect(list).toHaveStyle({ height: 1080 });
    expect(list.props.contentContainerStyle).toMatchObject({
      paddingHorizontal: 60,
      paddingBottom: 60,
    });
    expect(screen.queryByText("Show 36")).toBeNull();
  },
);

test.each([20, scaleSize(TVOS_TAB_BAR_TOP_INSET)])(
  "places the Apple TV library grid at the settled position with an inset of %i",
  async (topInset) => {
    stubReactNative({ OS: "ios", isTV: true });
    mockTopInset = topInset;
    await renderLibrary(LIBRARY_ID);

    await waitFor(() =>
      expect(libraryList().props.contentContainerStyle?.paddingTop).toBe(
        scaleSize(TVOS_TAB_BAR_TOP_INSET) + scaleSize(TVPadding.vertical),
      ),
    );
  },
);

test("fits as many posters across an Apple TV row as its width holds", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  // Seven 224pt posters and their 20pt gaps take 1688pt of 1800pt.
  await renderLibrary(LIBRARY_ID, shows(9));

  const first = await screen.findByText("Show 1");
  const last = await screen.findByText("Show 9");
  expect(screen.getByText("Show 7").parent).toBe(first.parent);
  expect(first.parent).toHaveStyle({
    justifyContent: "center",
    gap: 20,
    height: CARD_HEIGHT,
  });
  expect(screen.getByText("Show 8").parent).toBe(last.parent);
  expect(last.parent).not.toBe(first.parent);
  expect(last.parent?.props.autoFocus).toBe(true);
  expect(last.parent).toHaveStyle({ width: "100%" });
});

const measureGrid = async () => {
  const scrollView = libraryList();
  await fireEvent(scrollView, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 1920, height: 1080 } },
  });
  await fireEvent(scrollView, "contentSizeChange", 1920, 3000);
};

const scrollGrid = (y: number) =>
  fireEvent.scroll(libraryList(), {
    nativeEvent: {
      layoutMeasurement: { width: 1920, height: 1080 },
      contentOffset: { x: 0, y },
      contentSize: { width: 1920, height: Math.max(3000, y + 1080) },
    },
  });

/**
 * Answers for `items` from now on, each page once `beforePage` lets it: it is
 * told where the page starts and which request of these it is.
 */
const answerPages = (
  api: ReturnType<typeof makeApi>,
  items: { Id: string; Name: string }[],
  beforePage: (start: number, call: number) => Promise<void> | void,
) => {
  const starts: number[] = [];
  api.mock.onGet(/\/Items\?/).reply(async ({ url }) => {
    const params = new URL(url!).searchParams;
    if (params.get("limit") !== "0") {
      const start = Number(params.get("startIndex"));
      starts.push(start);
      try {
        await beforePage(start, starts.length);
      } catch {
        return [503, {}];
      }
    }
    return [200, listedItems(items, url!)];
  });
  return starts;
};
const failFirst = (_start: number, call: number) => {
  if (call === 1) throw new Error("unavailable");
};

test.each([37, 42, 43])(
  "keeps the Apple TV library poster mounted when the last of %i items arrive",
  async (total) => {
    stubReactNative({ OS: "ios", isTV: true });
    const scrollToOffset = jest.spyOn(FlatList.prototype, "scrollToOffset");
    const { api } = await renderLibrary(LIBRARY_ID, shows(total));
    await screen.findByText("Show 1");
    const toolbar = screen.getByText("Films");
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    answerPages(api, shows(total), () => pending);
    await measureGrid();
    const poster = await screen.findByText("Show 36");
    const row = poster.parent;
    // How long the list is was known all along, and with it its last row.
    expect(row?.props.autoFocus).toBe(total === 37);
    expect(row?.children).toHaveLength(total === 37 ? 2 : 7);
    expect(screen.queryByText("Show 37")).toBeNull();

    await act(async () => release());
    const last = await screen.findByText(`Show ${total}`);
    expect(screen.getByText("Films")).toBe(toolbar);
    expect(screen.getByText("Show 36")).toBe(poster);
    expect(screen.getByText("Show 36").parent).toBe(row);
    expect(screen.getByText("Show 37").parent).toBe(row);
    expect(row?.props.autoFocus).toBe(total === 37);
    expect(last.parent?.props.autoFocus).toBe(total !== 42);
    expect(scrollToOffset).not.toHaveBeenCalled();
  },
);

test("asks again for a TV page that failed as the grid is scrolled", async () => {
  stubReactNative({ OS: "android", isTV: true });
  const { api, errors } = await renderLibrary(LIBRARY_ID, shows(37));
  await screen.findByText("Show 1");
  const starts = answerPages(api, shows(37), failFirst);
  await measureGrid();
  const poster = await screen.findByText("Show 36");
  await screen.findByText("home.retry");
  expect(errors).toHaveLength(1);
  expect(starts).toEqual([36]);

  await scrollGrid(1500);
  expect(await screen.findByText("Show 37")).toBeTruthy();
  expect(screen.getByText("Show 36")).toBe(poster);
  expect(starts).toEqual([36, 36]);
});

test("offers a retry when an unscrollable TV grid fails to fill", async () => {
  stubReactNative({ OS: "ios", isTV: true });
  const { api, errors } = await renderLibrary(LIBRARY_ID, shows(37));
  await screen.findByText("Show 1");
  const starts = answerPages(api, shows(37), failFirst);

  await fireEvent(libraryList(), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 1920, height: 1080 } },
  });
  await fireEvent(libraryList(), "contentSizeChange", 1920, 620);
  const retry = await screen.findByText("home.retry");
  expect(errors).toHaveLength(1);
  expect(starts).toEqual([36]);
  await fireEvent.press(retry);
  expect(await screen.findByText("Show 37")).toBeTruthy();
  expect(starts).toEqual([36, 36]);
  expect(screen.queryByText("home.retry")).toBeNull();
});

test("goes on reading once a background refresh is done", async () => {
  stubReactNative({ OS: "android", isTV: true });
  const { api, client } = await renderLibrary(LIBRARY_ID, shows(37));
  await screen.findByText("Show 1");
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const starts = answerPages(api, shows(37), () => pending);
  await act(() => {
    void client.invalidateQueries({ queryKey: ["library-items", LIBRARY_ID] });
  });
  await waitFor(() => expect(starts).toEqual([0]));

  await measureGrid();
  await scrollGrid(1500);
  // As long as the list takes to report what is on the screen, and some more.
  await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
  expect(starts).toEqual([0]);
  await act(async () => release());
  expect(await screen.findByText("Show 37")).toBeTruthy();
  expect(starts).toEqual([0, 36]);
});

// The rows on the screen have the same numbers as before, so the list does not
// report them again.
test("reads on at the top of a TV list in another order", async () => {
  stubReactNative({ OS: "android", isTV: true });
  const { api } = await renderLibrary(LIBRARY_ID, shows(37));
  await screen.findByText("Show 1");
  await measureGrid();
  await screen.findByText("Show 37");

  const starts = answerPages(api, shows(37), () => {});
  await fireEvent.press(screen.getByText("library.sort"));
  const sheet = mockOpenSheet.mock.lastCall![0];
  await act(async () => sheet.groups[0].onSelect("DateCreated"));

  await waitFor(() => expect(starts).toEqual([0, 36]));
});

describe("the letters on TV", () => {
  type BackPressHandler = Parameters<typeof BackHandler.addEventListener>[1];
  const ROW = CARD_HEIGHT + 20;
  /** N1 is the 118th of 234 movies: the sixth in the 17th row of seven. */
  const N_ROW = 16 * ROW;

  const timesFocused = (title: string) =>
    jest
      .mocked(requestTVFocus)
      .mock.calls.filter(([card]) => (card as unknown) === title).length;

  /** The movies come once `beforePage` lets them, when it is given. */
  const renderLetters = async (beforePage?: () => Promise<void>) => {
    stubReactNative({ OS: "android", isTV: true });
    mockVersion = "10.11.3";
    const scrollToOffset = jest
      .spyOn(FlatList.prototype, "scrollToOffset")
      .mockImplementation(() => {});
    const handlers: BackPressHandler[] = [];
    jest
      .spyOn(BackHandler, "addEventListener")
      .mockImplementation((_event, handler) => {
        handlers.push(handler);
        return {
          remove: () => {
            handlers.splice(handlers.indexOf(handler), 1);
          },
        };
      });
    const movies = lettered(9);
    const { api } = await renderLibrary(
      LIBRARY_ID,
      movies,
      undefined,
      (server) => {
        if (beforePage) answerPages(server, movies, beforePage);
      },
    );
    await screen.findByText(beforePage ? "library.letters" : "A1");
    await measureGrid();
    // The list reports what is on the screen a quarter of a second later.
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    /**
     * Picks a letter. The page hears of the sheet's end from its route, once
     * that has left the screen: later than of the letter.
     */
    const pickOnly = async (letter: string) => {
      await fireEvent.press(screen.getByText("library.letters"));
      const sheet = mockOpenSheet.mock.lastCall![0];
      await act(async () => sheet.groups[0].onSelect(letter));
      return { leave: () => act(async () => sheet.onClose?.()) };
    };
    const pick = async (letter: string) => {
      const { leave } = await pickOnly(letter);
      await leave();
    };
    return {
      api,
      pick,
      pickOnly,
      scrollToOffset,
      pressBack: () =>
        act(async () =>
          handlers.at(-1)?.({ type: "hardwareBackPress", timeStamp: 0 }),
        ),
      focusRequest: () =>
        libraryList().props.ListHeaderComponent.props.focusRequest,
    };
  };

  test("lead to the first title's place and focus its card", async () => {
    const { api, pick, scrollToOffset, focusRequest } = await renderLetters();
    const letters = screen.getByText("library.letters");
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    answerPages(api, lettered(9), () => pending);

    await pick("N");
    // Until it is known what to show, the list stays, and the focus goes back
    // to the button: with nothing focused, Back would leave the page.
    const left = screen.getByText("A1").parent;
    await waitFor(() => expect(left).toHaveStyle({ opacity: 0.4 }));
    expect(focusRequest()).toEqual({ key: "letters" });
    expect(scrollToOffset).not.toHaveBeenCalled();

    await act(async () => release());
    await waitFor(() =>
      expect(scrollToOffset).toHaveBeenCalledWith({
        offset: N_ROW,
        animated: false,
      }),
    );
    expect(focusRequest()).toBeNull();
    expect(libraryList().props.data).toHaveLength(34);

    await scrollGrid(N_ROW);
    const card = await screen.findByText("N1");
    expect(card.parent).toHaveStyle({ opacity: 1 });
    // It shares its row with the last of the letter before.
    expect((await screen.findByText("M9")).parent).toBe(card.parent);
    await waitFor(() => expect(timesFocused("N1")).toBe(1));
    expect(screen.getByText("library.letters")).toBe(letters);

    // The same letter again leads back to it.
    await pick("N");
    await waitFor(() => expect(scrollToOffset).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(timesFocused("N1")).toBe(2));
  });

  // The button is there with the library, before the first of its movies.
  test("lead to their place when nothing of the list was there yet", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { pick, scrollToOffset } = await renderLetters(() => pending);
    await pick("N");
    expect(screen.queryByText("A1")).toBeNull();
    expect(scrollToOffset).not.toHaveBeenCalled();

    await act(async () => release());
    await waitFor(() =>
      expect(scrollToOffset).toHaveBeenCalledWith({
        offset: N_ROW,
        animated: false,
      }),
    );
    await scrollGrid(N_ROW);
    await screen.findByText("N1");
    await waitFor(() => expect(timesFocused("N1")).toBe(1));
  });

  test("keep the focus on the card when the sheet leaves after it", async () => {
    const { pickOnly, scrollToOffset, focusRequest } = await renderLetters();
    const { leave } = await pickOnly("N");
    await waitFor(() => expect(scrollToOffset).toHaveBeenCalledTimes(1));
    await scrollGrid(N_ROW);
    await screen.findByText("N1");
    // Longer than the focus takes: the sheet still holds it.
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(timesFocused("N1")).toBe(0);

    await leave();
    expect(focusRequest()).toBeNull();
    await waitFor(() => expect(timesFocused("N1")).toBe(1));
  });

  test("get the focus back when their sheet is left without one", async () => {
    const { focusRequest } = await renderLetters();
    await fireEvent.press(screen.getByText("library.letters"));
    await act(async () => mockOpenSheet.mock.lastCall![0].onClose?.());
    expect(focusRequest()).toEqual({ key: "letters" });
  });

  // Above a letter in the second row the end of the first one still shows.
  test("are gone back to with Back from the second row too", async () => {
    const { pick, scrollToOffset, pressBack } = await renderLetters();
    await pick("B");
    await waitFor(() =>
      expect(scrollToOffset).toHaveBeenCalledWith({
        offset: ROW,
        animated: false,
      }),
    );
    await scrollGrid(ROW);
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    await fireEvent(await screen.findByText("B1"), "focus");

    expect(await pressBack()).toBe(true);
  });

  test("are gone back to with Back from the posters, once", async () => {
    const { pick, scrollToOffset, pressBack, focusRequest } =
      await renderLetters();
    await fireEvent(screen.getByText("A1"), "focus");
    expect(await pressBack()).toBe(false);

    await pick("N");
    await waitFor(() => expect(scrollToOffset).toHaveBeenCalledTimes(1));
    await scrollGrid(N_ROW);
    await fireEvent(await screen.findByText("N1"), "focus");

    expect(await pressBack()).toBe(true);
    expect(scrollToOffset).toHaveBeenLastCalledWith({
      offset: 0,
      animated: false,
    });
    expect(focusRequest()).toEqual({ key: "letters" });
    expect(await pressBack()).toBe(false);
  });
});

test("keeps the selected TV tab mounted when its items replace the grid", async () => {
  stubReactNative({ OS: "android", isTV: true });
  const scrollToOffset = jest
    .spyOn(FlatList.prototype, "scrollToOffset")
    .mockImplementation(() => {});
  mockVersion = "12.0.0";
  const { api } = await renderLibrary(LIBRARY_ID, shows(2));
  const tab = await screen.findByText("library.tabs.playlists");
  api.mock.onGet(/\/Items\?/).reply(200, {
    Items: Array.from({ length: 10 }, (_, index) => ({
      Id: `list-${index}`,
      Type: "Playlist",
      Name: `Videos ${index}`,
    })),
    TotalRecordCount: 10,
  });
  await fireEvent.press(tab);
  await screen.findByText("Videos 0");
  expect(scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false });
  expect(screen.getByText("library.tabs.playlists")).toBe(tab);
  expect(screen.queryByText("library.sort")).toBeNull();
  // Nine 180pt squares and their 20pt gaps take 1780pt of 1800pt.
  expect(libraryList().props.data).toHaveLength(2);
});

// The TV tab bar centres its tabs and makes each one focusable, so from the end
// of a grid narrower than it Android's focus search reaches the outermost tab
// and a left or right press leaves the grid. The grid traps those directions,
// and leaves up and down free for the toolbar and the tab bar.
test("keeps left and right presses inside the TV grid", async () => {
  stubReactNative({ OS: "android", isTV: true });
  await renderLibrary(LIBRARY_ID, [
    { Id: "a", Name: "A" },
    { Id: "b", Name: "B" },
    { Id: "c", Name: "C" },
  ]);

  const first = await screen.findByText("A");
  expect(first.parent?.props.autoFocus).toBeFalsy();
  const grid = screen.root;
  expect(grid?.props).toEqual(
    expect.objectContaining({ trapFocusLeft: true, trapFocusRight: true }),
  );
  expect(grid?.props?.trapFocusUp).toBeFalsy();
  expect(grid?.props?.trapFocusDown).toBeFalsy();
});

const lastSort = (api: ReturnType<typeof libraryServer>) => {
  const { url } = api.mock.history.get
    .filter(({ url }) => new URL(url!).pathname === "/Items")
    .at(-1)!;
  const params = new URL(url!).searchParams;
  return [params.getAll("sortBy")[0], params.get("sortOrder")];
};

// The order was picked for the sort that is gone: kept, it would open the
// library from Z to A.
test("drops the order with a sort the library does not offer, until one is picked", async () => {
  stubReactNative({ OS: "android", isTV: true });
  storage.set("sortByPreference", JSON.stringify({ [LIBRARY_ID]: "Studio" }));
  storage.set(
    "sortOrderPreference",
    JSON.stringify({ [LIBRARY_ID]: "Descending" }),
  );
  const { api } = await renderLibrary(LIBRARY_ID, shows(1));
  await screen.findByText("Show 1");
  expect(lastSort(api)).toEqual(["SortName", "Ascending"]);

  await fireEvent.press(screen.getByText("library.sort"));
  const groups = mockOpenSheet.mock.lastCall?.[0].groups ?? [];
  const selected = groups.flatMap((group) =>
    group.options.filter((option) => option.selected).map((o) => o.label),
  );
  expect(selected).toEqual(["Name", "Ascending"]);

  await act(async () => groups[1].onSelect("Descending"));
  await screen.findByText("Show 1");
  expect(lastSort(api)).toEqual(["SortName", "Descending"]);
});

// The sheet shows Name, Ascending in place of the saved sort. A sort picked
// there goes with the order on screen, not with the one kept from the old sort.
test.each([
  // Name is already ticked, and a press on it still picks it.
  ["Studio", "SortName", "SortName", "Ascending"],
  ["Studio", "PremiereDate", "PremiereDate", "Ascending"],
  // Offered by a Movies library, so its order was on screen and stays.
  ["PremiereDate", "SortName", "SortName", "Descending"],
])(
  "with %s saved newest first, picking %s sorts by %s %s",
  async (saved, picked, sortBy, sortOrder) => {
    stubReactNative({ OS: "android", isTV: true });
    storage.set("sortByPreference", JSON.stringify({ [LIBRARY_ID]: saved }));
    storage.set(
      "sortOrderPreference",
      JSON.stringify({ [LIBRARY_ID]: "Descending" }),
    );
    const { api } = await renderLibrary(LIBRARY_ID, shows(1));
    await screen.findByText("Show 1");
    await fireEvent.press(screen.getByText("library.sort"));

    const groups = mockOpenSheet.mock.lastCall?.[0].groups ?? [];
    await act(async () => groups[0].onSelect(picked));
    await screen.findByText("Show 1");

    expect(lastSort(api)).toEqual([sortBy, sortOrder]);
    // And the library opens the same way next time.
    const kept = (key: string) =>
      JSON.parse(storage.getString(key) ?? "{}")[LIBRARY_ID];
    expect(kept("sortByPreference")).toBe(sortBy);
    expect(kept("sortOrderPreference")).toBe(sortOrder);
  },
);

// TV opens a playlist in this page. It lists the videos in it, so it takes
// their sorts and not those of a list of playlists.
test("sorts an opened playlist by what its videos have", async () => {
  stubReactNative({ OS: "android", isTV: true });
  await renderLibrary(LIBRARY_ID, shows(1), { Type: "Playlist" });
  await screen.findByText("Show 1");
  await fireEvent.press(screen.getByText("library.sort"));

  const labels = mockOpenSheet.mock.lastCall?.[0].groups.flatMap((group) =>
    group.options.map((option) => option.label),
  );
  expect(labels).toEqual(
    expect.arrayContaining(["Community Rating", "Date Played", "Runtime"]),
  );
  expect(labels).not.toContain("Date Playlist Updated");
});
