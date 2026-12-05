import { useState } from 'react';
import type { Product, ProductChanges, SizeUnit } from '../../types';
import { PrimaryButton, SecondaryButton, SelectInput, TextInput } from '../ui/formControls';

/** How a product reads in a line: name · brand · size · pack. */
export function productSummary(product: Product): string {
  return [
    product.name,
    product.brand,
    product.variant,
    product.sizeValue !== undefined && product.sizeUnit ? `${product.sizeValue} ${product.sizeUnit}` : undefined,
    product.packCount ? `${product.packCount}-pack` : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * Receipts › an item › Edit: what the product is called and its details, or
 * that it's the same as another product (merge), or that this line isn't
 * this product at all (split). What the user sets is kept for good.
 */
export function ProductEditor({
  product,
  others,
  sizeUnits,
  canSplit,
  busy,
  onSave,
  onMerge,
  onSplit,
  onClose,
}: {
  product: Product;
  /** Every other product, for "same product as". */
  others: Product[];
  sizeUnits: readonly SizeUnit[];
  /** The product has other purchases this line could be told apart from. */
  canSplit: boolean;
  busy: boolean;
  onSave: (changes: ProductChanges) => Promise<void>;
  onMerge: (into: number) => Promise<void>;
  onSplit: () => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(product.name);
  const [brand, setBrand] = useState(product.brand ?? '');
  const [size, setSize] = useState(product.sizeValue === undefined ? '' : String(product.sizeValue));
  const [unit, setUnit] = useState<SizeUnit | ''>(product.sizeUnit ?? '');
  const [pack, setPack] = useState(product.packCount === undefined ? '' : String(product.packCount));
  const sizeValue = Number(size);
  const sizeOk = size.trim() === '' || (Number.isFinite(sizeValue) && sizeValue > 0 && unit !== '');
  const packValue = Number(pack);
  const packOk = pack.trim() === '' || (Number.isInteger(packValue) && packValue >= 1);

  return (
    <div role="group" aria-label={`Edit ${product.name}`} className="mt-1 flex flex-col gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[2fr_1fr]">
        <label className="text-xs text-slate-500">
          Name
          <TextInput value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="text-xs text-slate-500">
          Brand
          <TextInput value={brand} onChange={(e) => setBrand(e.target.value)} />
        </label>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="w-24 text-xs text-slate-500">
          Size
          <TextInput inputMode="decimal" value={size} onChange={(e) => setSize(e.target.value)} />
        </label>
        <label className="w-24 text-xs text-slate-500">
          Unit
          <SelectInput value={unit} onChange={(e) => setUnit(e.target.value as SizeUnit | '')}>
            <option value="">—</option>
            {sizeUnits.map((each) => (
              <option key={each} value={each}>
                {each}
              </option>
            ))}
          </SelectInput>
        </label>
        <label className="w-20 text-xs text-slate-500">
          Pack of
          <TextInput inputMode="numeric" value={pack} onChange={(e) => setPack(e.target.value)} />
        </label>
        <PrimaryButton
          disabled={busy || !name.trim() || !sizeOk || !packOk}
          onClick={async () => {
            await onSave({
              name: name.trim(),
              brand: brand.trim() || null,
              variant: product.variant ?? null,
              sizeValue: size.trim() === '' ? null : sizeValue,
              sizeUnit: size.trim() === '' ? null : (unit as SizeUnit),
              packCount: pack.trim() === '' ? null : packValue,
            });
            onClose();
          }}
        >
          Save
        </PrimaryButton>
        <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
        {others.length > 0 && (
          <SelectInput
            aria-label="Same product as"
            className="!w-auto"
            value=""
            disabled={busy}
            onChange={async (e) => {
              if (e.target.value === '') return;
              await onMerge(Number(e.target.value));
              onClose();
            }}
          >
            <option value="">Same product as…</option>
            {others.map((other) => (
              <option key={other.id} value={other.id}>
                {productSummary(other)}
              </option>
            ))}
          </SelectInput>
        )}
        {canSplit && (
          <SecondaryButton
            disabled={busy}
            onClick={async () => {
              await onSplit();
              onClose();
            }}
          >
            Not this product
          </SecondaryButton>
        )}
      </div>
    </div>
  );
}
