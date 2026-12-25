import type { paths } from "@/shared/api/generated";

/** The HTTP adapter supplies an empty object when the entire query is optional. */
export type GetQuery<Path extends keyof paths> = NonNullable<
  NonNullable<paths[Path]["get"]>["parameters"]["query"]
>;

// The analysis UI represents inactive filters as explicit undefined. The URL builder omits them.
export type FilterQuery<Path extends keyof paths> = WithOptionalFilters<GetQuery<Path>>;
type WithOptionalFilters<T> = {
  [K in keyof T]: undefined extends T[K] ? T[K] | undefined : T[K];
};
