# BillItem 组件使用指南

## 1. BillItem 组件定义

### 位置
[components/BillItem.tsx](components/BillItem.tsx)

### Props 接口
```typescript
export interface BillItemProps {
  id: number;                           // 账单 ID
  type: string;                         // 账单类型名称（如："餐饮"、"交通"）
  typeId: number;                       // 类别 ID
  icon: string;                         // 类别图标
  remark: string;                       // 账单备注/说明
  amount: number;                       // 显示金额（支出为负数，收入为正数）
  payType?: '1' | '2';                  // '1'=支出，'2'=收入
  onDeleteSuccess?: () => void;         // 删除成功回调
  onDelete?: (payload: { id: number; localId?: string; syncStatus?: 'syncing' | 'synced' | 'failed' }) => Promise<void> | void;  // 本地乐观数据删除回调
  onDeleteServer?: (serverId: number) => Promise<void> | void;  // 服务端已有账单删除回调
  onEdit?: (id: number) => void;        // 编辑回调
  isLast?: boolean;                     // 是否是最后一个项目
  // 同步状态相关
  syncStatus?: 'syncing' | 'synced' | 'failed';  // 同步状态
  localId?: string;                     // 本地唯一 ID
  onRetry?: (localId: string) => void;  // 重试回调
  isHighlighted?: boolean;              // 是否高亮（新增/同步后闪烁提示）
}
```

---

## 2. BillItem 调用位置

### 2.1 历史说明（ListRefactored.tsx / billStore.ts）

早期规划的 `pages/ListRefactored.tsx` 与 `stores/billStore.ts` 方案未落地，相关文件已从仓库删除，不再作为参考。当前实现以 `pages/List.tsx` 为准，分组与行渲染位于 `components/BillGroupItem.tsx`，数据转换位于 `utils/billListUtils.ts`。

### 2.2 当前调用位置

- 列表页: [pages/List.tsx](pages/List.tsx)（`FlatList` + `BillRowItem`）
- 分组/行渲染: [components/BillGroupItem.tsx](components/BillGroupItem.tsx)（最终渲染 `BillItem`）
- 数据拉取与列表状态: [hooks/useBillListData.ts](hooks/useBillListData.ts)
- 数据转换: [utils/billListUtils.ts](utils/billListUtils.ts)（`transformDailyBills`）

`BillGroupItem.tsx` 中渲染 `BillItem` 的实际写法（节选）：

```typescript
{item.items.map((subItem: SubItem, index: number) => (
  <BillItem
    key={subItem.localId || subItem.id}
    isHighlighted={subItem.localId === highlightedLocalId}
    onDeleteSuccess={onDeleteSuccess}
    onDelete={onDelete}
    onDeleteServer={onDeleteServer}
    onEdit={onEdit}
    onRetry={onRetry}
    isLast={index === item.items.length - 1}
    {...subItem}
  />
))}
```

---

## 3. 数据结构详解

### 3.1 账单原始数据 (API 返回)

**来源**: [types/bill.ts](types/bill.ts)

```typescript
export interface BillDetail {
  id: number;
  pay_type: string;        // "1" = 支出, "2" = 收入
  amount: string;          // 金额（字符串格式，需转换为数字）
  date: string;            // 日期
  type_id: string;         // 类别 ID
  type_name: string;       // 类别名称（如："餐饮"、"交通"）
  remark: string;          // 备注
  create_time: string;     // 创建时间
}

export interface DailyBill {
  date: string;
  bills: BillDetail[];
}
```

### 3.2 收入/支出标识

**关键字段**: `pay_type`

| pay_type 值 | 含义 | amount 符号 | 说明 |
|------------|------|-----------|------|
| `"1"` | 支出（expense） | 负数 显示 | 如果是支出 ¥100，显示为 -¥100 |
| `"2"` | 收入（income） | 正数 显示 | 如果是收入 ¥100，显示为 +¥100 |

### 3.3 数据转换流程

当前转换逻辑位于 `utils/billListUtils.ts` 的 `transformDailyBills(list, getCategoryIcon)`，返回 `DailyBillGroup[]`：

- `parseFloat(bill.amount)` 得到正数金额 `rawAmount`；
- `bill.pay_type === '1'` 表示支出，`amount` 取负数；否则为正数收入；
- 按支出/收入分别累计为 `DailyBillGroup.total` / `DailyBillGroup.income`；
- 输出 `SubItem` 字段：`id`、`type`（`type_name`）、`icon`、`remark`、`amount`、`typeId`（`type_id`）、`payType`（保留字符串 `'1'`/`'2'`）、`date`、`rawAmount`。

---

## 4. 历史方案说明（原 billStore.ts）

原 `stores/billStore.ts` 规划用 Zustand 集中管理列表状态，并提供 `BillItem` / `DailyBillGroup` 类型与 `transformBillData` 转换函数，但该方案从未落地、文件已删除。切勿照抄旧文档中的 Store 类型或转换函数；当前类型定义见 [components/BillGroupItem.tsx](components/BillGroupItem.tsx)（`SubItem` / `DailyBillGroup`），转换逻辑见 `utils/billListUtils.ts` 的 `transformDailyBills`。

---

## 5. 完整使用示例

### 5.1 当前实现流程

1. `hooks/useBillListData.ts` 负责拉取账单数据、调用 `transformDailyBills` 转换为 `DailyBillGroup[]`，并生成扁平化的 `flatRows`（表头行 + 账单行）。
2. `pages/List.tsx` 用 `FlatList` 渲染 `flatRows`，通过 `BillRowActionsProvider` 下发删除/编辑/重试等回调，`renderRow` 返回 `BillRowItem`。
3. `components/BillGroupItem.tsx` 中的 `BillRowItem` / `BillGroupItem` 渲染表头与 `BillItem`。

### 5.2 API 数据示例

```typescript
// API 返回的原始数据（节选）
const apiResponse = {
  code: 200,
  msg: "success",
  data: {
    totalExpense: 173.50,
    totalIncome: 500.00,
    totalPage: 1,
    list: [
      {
        date: "2024-01-15",
        bills: [
          {
            id: 1,
            pay_type: "1",              // ← 支出
            amount: "50.00",
            date: "2024-01-15",
            type_id: "1",
            type_name: "餐饮",
            remark: "午餐",
            create_time: "2024-01-15T12:00:00.000Z"
          },
          {
            id: 3,
            pay_type: "2",              // ← 收入
            amount: "500.00",
            date: "2024-01-15",
            type_id: "10",
            type_name: "薪资",
            remark: "月工资",
            create_time: "2024-01-15T10:00:00.000Z"
          }
        ]
      }
    ]
  }
};
```

---

## 6. 关键要点总结

| 字段 | 来源 | 说明 | 示例 |
|------|------|------|------|
| **pay_type** | API (`BillDetail`) | "1"=支出 / "2"=收入 | "1" |
| **payType** | `SubItem` / `BillItem` | '1'=支出 / '2'=收入（字符串） | '1' |
| **amount** | `SubItem` / `BillItem` | 支出为负数，收入为正数 | -50.00 或 500.00 |
| **rawAmount** | `SubItem` | 原始金额，总是正数 | 50.00 或 500.00 |
| **type_name** | API | 类别名称 | "餐饮" |
| **type** | `SubItem` / `BillItem` | 类别名称（同 type_name） | "餐饮" |

### 记住：
- **收入/支出的标识**: `payType`（`'1'`=支出，`'2'`=收入）或 API 的 `pay_type`（`"1"`=支出，`"2"`=收入）
- **显示金额的正负**: `amount` 为负数表示支出，正数表示收入
- **原始金额**: `rawAmount` 始终为正数，不受支出/收入类型影响
- **数据转换**: 当前由 `utils/billListUtils.ts` 的 `transformDailyBills()` 完成

---

## 7. 相关文件快速导航

- [components/BillItem.tsx](components/BillItem.tsx) - 组件定义
- [components/BillGroupItem.tsx](components/BillGroupItem.tsx) - 分组/行渲染与 `SubItem`、`DailyBillGroup` 类型
- [types/bill.ts](types/bill.ts) - API 类型定义
- [pages/List.tsx](pages/List.tsx) - 实际使用位置
- [hooks/useBillListData.ts](hooks/useBillListData.ts) - 列表数据与状态
- [utils/billListUtils.ts](utils/billListUtils.ts) - 数据转换
- [context/CategoryContext.tsx](context/CategoryContext.tsx) - 类别图标提供者
- `stores/billStore.ts`、`pages/ListRefactored.tsx` - 历史方案，已删除
