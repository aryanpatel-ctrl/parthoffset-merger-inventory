/**
 * The Category and Paper Type filters of a list (owner 2026-11-09, as the current app's lists): the active categories and
 * paper types, sorted by name, read once and shared by every list for ten minutes. A category narrows the paper types to the
 * ones it allows (a category that allows none allows all), as on the order form.
 */
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import apiClient from "../../api/client";

const KEEP = 10 * 60_000;
const listOf = (res) => {
  const d = res?.data;
  const rows = Array.isArray(d?.data) ? d.data : Array.isArray(d) ? d : [];
  return [...rows].sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
};
const idOf = (v) => String(v?._id ?? v);

export function useCategoryFilters() {
  const categories = useQuery({ queryKey: ["list-filter", "categories"], queryFn: async () => listOf(await apiClient.get("/category?status=1&limit=500")), staleTime: KEEP });
  const paperTypes = useQuery({ queryKey: ["list-filter", "paper-types"], queryFn: async () => listOf(await apiClient.get("/paper-type?status=1&limit=1000")), staleTime: KEEP });
  return useMemo(() => {
    const cats = categories.data ?? [];
    const papers = paperTypes.data ?? [];
    return {
      categoryOptions: cats.map((c) => ({ value: c._id, label: c.name })),
      paperTypeOptions: (categoryId) => {
        const allowed = (cats.find((c) => c._id === categoryId)?.allowedPaperTypes ?? []).map(idOf);
        return papers.filter((p) => !categoryId || !allowed.length || allowed.includes(String(p._id))).map((p) => ({ value: p._id, label: p.name }));
      },
    };
  }, [categories.data, paperTypes.data]);
}

/** The two filters as a list's toolbar shows them: choosing a category clears a paper type it does not allow */
export function categoryFilters(report, options) {
  const categoryId = report.filterValues.categoryId;
  return [
    { key: "categoryId", label: "Category", placeholder: "All Categories", options: options.categoryOptions, value: categoryId, onChange: (v) => report.setFilter("categoryId", v, { paperTypeId: "" }) },
    { key: "paperTypeId", label: "Paper type", placeholder: "All Paper Types", options: options.paperTypeOptions(categoryId), value: report.filterValues.paperTypeId, onChange: (v) => report.setFilter("paperTypeId", v) },
  ];
}
