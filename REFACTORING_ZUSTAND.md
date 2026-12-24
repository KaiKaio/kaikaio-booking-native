# Zustand 状态管理重构方案

> **本文档为历史归档，2026-12 已废弃，勿据此开发。**
>
> **⚠️ 已废弃**：本方案未落地，`stores/billStore.ts` 与 `pages/ListRefactored.tsx` 已从仓库删除。本文档仅保留作为历史记录，当前列表页状态管理以 `pages/List.tsx` 为准。

## 为什么废弃

- 原方案计划新增 `stores/billStore.ts` 集中管理账单列表状态，并将 `pages/List.tsx` 改写为 `pages/ListRefactored.tsx`；该方案最终没有合入，两个文件均已删除。
- 列表状态由现有页面与 hooks 承担：`hooks/useBillListData.ts` 负责数据拉取、转换结果与扁平化行数据，`pages/List.tsx` 负责界面与交互；单纯为列表引入全局 Store 收益有限，反而增加状态来源。
- 数据转换依赖 `CategoryContext` 提供的 `getCategoryIcon`，留在组件/hook 侧更自然，避免 Store 直接耦合 Context。
- 无需持久化账单列表：账单实时从服务端获取，上次选择的日期已单独存入 AsyncStorage，登录态由 token 管理，不放在 Store 中。

## 现状指引

- 列表页与交互：[pages/List.tsx](pages/List.tsx)
- 列表数据 / 状态 / 扁平化：[hooks/useBillListData.ts](hooks/useBillListData.ts)
- 分组与行渲染、`SubItem` / `DailyBillGroup` 类型：[components/BillGroupItem.tsx](components/BillGroupItem.tsx)
- 数据转换：`transformDailyBills` 位于 [utils/billListUtils.ts](utils/billListUtils.ts)
- BillItem 使用说明：[BILLITEM_USAGE_GUIDE.md](BILLITEM_USAGE_GUIDE.md)

后续如需扩展列表状态，请沿用 `hooks/useBillListData.ts` 的 hook 组织方式，不要再按本文档创建 Zustand Store。
