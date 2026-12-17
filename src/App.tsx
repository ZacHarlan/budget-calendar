import { useMemo, useState } from 'react';
import type {
  AppView,
  CalendarEntry,
  ISODate,
  Occurrence,
  RecurringRule,
} from './types';
import { useAccountFilter } from './hooks/useAccountFilter';
import { useAccounts } from './hooks/useAccounts';
import { useDemoMode } from './hooks/useDemoMode';
import { useMediaQuery } from './hooks/useMediaQuery';
import { useMonthData } from './hooks/useMonthData';
import { useRecurringRules } from './hooks/useRecurringRules';
import { useSafeToSpend } from './hooks/useSafeToSpend';
import { useSettings } from './hooks/useSettings';
import { useTransactionSearch } from './hooks/useTransactionSearch';
import { useWelcome } from './hooks/useWelcome';
import { monthStartISO, todayISO } from './services/dateUtils';
import { AccountsModal } from './components/accounts/AccountsModal';
import { ChatPage } from './components/chat/ChatPage';
import { ReceiptsPage } from './components/receipts/ReceiptsPage';
import { AgendaView } from './components/agenda/AgendaView';
import { SubscriptionsPage } from './components/subscriptions/SubscriptionsPage';
import { CalendarGrid } from './components/calendar/CalendarGrid';
import { CalGreeting } from './components/cal/CalGreeting';
import { AppHeader } from './components/layout/AppHeader';
import { AttentionNotice } from './components/layout/AttentionNotice';
import { DayDetailPanel } from './components/calendar/DayDetailPanel';
import { LegacyDataBanner } from './components/migration/LegacyDataBanner';
import { Welcome } from './components/onboarding/Welcome';
import { GmailReturnBanner } from './components/settings/GmailReturnBanner';
import { OccurrenceActionDialog } from './components/recurring/OccurrenceActionDialog';
import { RecurringManager } from './components/recurring/RecurringManager';
import { DebtPage } from './components/debt/DebtPage';
import { ForecastPage } from './components/forecast/ForecastPage';
import { ReportsPage } from './components/reports/ReportsPage';
import { ShopLocalPage } from './components/shopLocal/ShopLocalPage';
import { RecurringRuleForm } from './components/recurring/RecurringRuleForm';
import { BankSyncModal } from './components/sync/BankSyncModal';
import { SearchHighlightContext } from './components/search/SearchHighlightContext';
import { TransactionSearch } from './components/search/TransactionSearch';
import { SettingsModal, type SettingsSection } from './components/settings/SettingsModal';
import { TransactionModal, type TransactionModalMode } from './components/transactions/TransactionModal';

type ActiveModal =
  | { type: 'none' }
  | { type: 'accounts' }
  | { type: 'dayDetail'; date: ISODate }
  | { type: 'transaction'; mode: TransactionModalMode }
  | { type: 'occurrenceAction'; occurrence: Occurrence }
  | { type: 'recurringManager' }
  | { type: 'ruleForm'; rule?: RecurringRule }
  | { type: 'bankSync' }
  | { type: 'settings'; section?: SettingsSection };

/**
 * The app, on the user's own data or — in demo mode — on the made-up demo
 * household. Switching remounts everything below, so not one piece of state
 * loaded from one dataset survives into the other.
 */
export function App() {
  const { demo, toggleDemo } = useDemoMode();
  return <AppShell key={demo ? 'demo' : 'live'} demo={demo} onToggleDemo={toggleDemo} />;
}

function AppShell({ demo, onToggleDemo }: { demo: boolean; onToggleDemo: () => void }) {
  const [monthAnchor, setMonthAnchor] = useState<ISODate>(monthStartISO(todayISO()));
  const [modal, setModal] = useState<ActiveModal>({ type: 'none' });
  const [view, setView] = useState<AppView>('calendar');

  const { accounts, loading: accountsLoading } = useAccounts();
  const { filter, setFilter, label: filterName, singleAccountId, several } = useAccountFilter(accounts, accountsLoading);
  const { rules } = useRecurringRules();
  const { settings } = useSettings();
  const { days, weeks, today, cashView } = useMonthData(monthAnchor, filter);
  const isDesktop = useMediaQuery('(min-width: 768px)');
  const welcome = useWelcome({ demo, accountCount: accounts.length, accountsLoading });

  // The chip only shows on the calendar; nothing is loaded for it elsewhere.
  const spendable = useSafeToSpend(filter, view === 'calendar');
  // A low-balance warning means an overdraft only when the balance is cash (no card or loan in view).
  const thresholdCents = cashView ? settings.lowBalanceThresholdCents : null;
  const [searchQuery, setSearchQuery] = useState('');
  const search = useTransactionSearch(searchQuery, filter);
  const searchMatchIds = useMemo(
    () => new Set((search.result?.hits ?? []).flatMap((hit) => (hit.id === undefined ? [] : [hit.id]))),
    [search.result],
  );

  const close = () => setModal({ type: 'none' });

  /** From a search result: show that day on the calendar, with its entries open. */
  const jumpToDate = (date: ISODate) => {
    setView('calendar');
    setMonthAnchor(monthStartISO(date));
    setModal({ type: 'dayDetail', date });
  };

  const openEntry = (entry: CalendarEntry) => {
    if (entry.kind === 'transaction') {
      setModal({ type: 'transaction', mode: { kind: 'edit', transaction: entry.transaction, display: entry.display } });
    } else {
      setModal({ type: 'occurrenceAction', occurrence: entry.occurrence });
    }
  };

  const addTransactionOn = (date: ISODate) =>
    setModal({ type: 'transaction', mode: { kind: 'add', date } });

  const detailDay = modal.type === 'dayDetail' ? days.find((d) => d.date === modal.date) : undefined;

  // First run: the welcome instead of the app (Sync bank's account picker can open over it).
  if (welcome.show) {
    return (
      <div className="mx-auto min-h-screen max-w-7xl px-3 py-4 sm:px-6">
        <LegacyDataBanner />
        <Welcome
          accounts={accounts}
          onTryDemo={onToggleDemo}
          onChooseBankAccounts={() => setModal({ type: 'bankSync' })}
          onFinish={welcome.finish}
          error={welcome.error}
        />
        {modal.type === 'bankSync' && <BankSyncModal accounts={accounts} onClose={close} />}
      </div>
    );
  }

  return (
    <SearchHighlightContext.Provider value={searchMatchIds}>
    <div className="mx-auto min-h-screen max-w-7xl px-3 py-4 sm:px-6">
      <AppHeader
        monthAnchor={monthAnchor}
        accounts={accounts}
        filter={filter}
        filterLabel={filterName}
        onMonthChange={setMonthAnchor}
        onFilterChange={setFilter}
        onSyncBank={() => setModal({ type: 'bankSync' })}
        onManageAccounts={() => setModal({ type: 'accounts' })}
        onManageRecurring={() => setModal({ type: 'recurringManager' })}
        onOpenSettings={() => setModal({ type: 'settings' })}
        view={view}
        onViewChange={setView}
        safeToSpend={spendable}
        demo={demo}
        onToggleDemo={onToggleDemo}
        search={
          <TransactionSearch
            query={searchQuery}
            onQueryChange={setSearchQuery}
            result={search.result}
            searching={search.searching}
            error={search.error}
            accounts={accounts}
            showAccount={several}
            onJump={jumpToDate}
          />
        }
      />

      {demo ? (
        <div role="status" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
          <span>
            <span className="font-semibold">Demo data.</span> You&apos;re looking at a made-up household — one earner, two years of history, three cards, a car loan
            and a student loan. Nothing here touches your own data, and changes reset tomorrow.
          </span>
          <button type="button" onClick={onToggleDemo} className="ml-auto font-semibold underline">
            Back to my data
          </button>
        </div>
      ) : (
        <LegacyDataBanner />
      )}
      <GmailReturnBanner onOpenSettings={() => setModal({ type: 'settings', section: 'email' })} />
      {/* What has stopped working (email, AI key, bank, backups), each with a way to the Settings section that fixes it. The demo has none. */}
      {!demo && <AttentionNotice onOpenSettings={(section) => setModal({ type: 'settings', section })} />}

      {view === 'spending' || view === 'budgets' || view === 'burndown' || view === 'networth' || view === 'year' ? (
        <ReportsPage
          report={view}
          onJumpToDate={jumpToDate}
          filter={filter}
          accountName={filter === 'all' ? undefined : filterName}
          onOpenSettings={() => setModal({ type: 'settings', section: 'ai' })}
        />
      ) : view === 'forecast' ? (
        <ForecastPage filter={filter} />
      ) : view === 'debt' ? (
        <DebtPage />
      ) : view === 'local' ? (
        <ShopLocalPage demo={demo} onOpenSettings={() => setModal({ type: 'settings', section: 'shop' })} />
      ) : view === 'subscriptions' ? (
        <SubscriptionsPage filter={filter} />
      ) : view === 'receipts' ? (
        <ReceiptsPage onOpenSettings={() => setModal({ type: 'settings', section: 'ai' })} />
      ) : view === 'chat' ? (
        <ChatPage onOpenSettings={() => setModal({ type: 'settings', section: 'chat' })} />
      ) : (
        <>
          <CalGreeting />
          {accounts.length === 0 && !accountsLoading && (
            <div className="mb-4 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm text-indigo-900">
              No accounts yet.{' '}
              <button type="button" className="font-semibold underline" onClick={welcome.reopen}>
                Get started
              </button>{' '}
              — connect your bank or import a bank file.
            </div>
          )}

          {isDesktop ? (
            <CalendarGrid
              weeks={weeks}
              monthAnchor={monthAnchor}
              today={today}
              thresholdCents={thresholdCents}
              onMonthChange={setMonthAnchor}
              onAddTransaction={addTransactionOn}
              onOpenDetail={(date) => setModal({ type: 'dayDetail', date })}
              onEntryClick={openEntry}
            />
          ) : (
            <AgendaView
              days={days}
              today={today}
              thresholdCents={thresholdCents}
              onAddTransaction={addTransactionOn}
              onEntryClick={openEntry}
            />
          )}

          <p className="mt-3 text-xs text-slate-600">
            <span className="text-emerald-700">Green</span> deposits ·{' '}
            <span className="text-blue-700">blue</span> posted withdrawals ·{' '}
            <span className="text-rose-700">red</span> upcoming withdrawals ·{' '}
            <span className="text-purple-700">purple</span> recurring expenses (dashed = projected). The right-hand
            number in each day is the projected end-of-day balance
            {filter === 'all' ? ' across all accounts' : several ? ' across the accounts picked' : ''}; from today on, when it falls below your low-balance
            threshold the total turns red, and from the next day on entries turn red too until the balance recovers. Days already past keep
            their colours, and are marked only if the balance went below zero.
          </p>
        </>
      )}

      {modal.type === 'accounts' && <AccountsModal
          accounts={accounts}
          onClose={close}
          onAddFromBank={() => setModal({ type: 'bankSync' })}
          onOpenBankSettings={() => setModal({ type: 'settings', section: 'bank' })}
        />}
      {detailDay && (
        <DayDetailPanel
          day={detailDay}
          today={today}
          thresholdCents={thresholdCents}
          onClose={close}
          onAddTransaction={() => addTransactionOn(detailDay.date)}
          onEntryClick={openEntry}
        />
      )}
      {modal.type === 'transaction' && (
        <TransactionModal
          mode={modal.mode}
          accounts={accounts}
          defaultAccountId={singleAccountId}
          onClose={close}
        />
      )}
      {modal.type === 'occurrenceAction' && (
        <OccurrenceActionDialog
          occurrence={modal.occurrence}
          onClose={close}
          onEditOccurrence={() =>
            setModal({ type: 'transaction', mode: { kind: 'editOccurrence', occurrence: modal.occurrence } })
          }
          onEditSeries={() => {
            const rule = rules.find((r) => r.id === modal.occurrence.ruleId);
            if (rule) setModal({ type: 'ruleForm', rule });
          }}
        />
      )}
      {modal.type === 'recurringManager' && (
        <RecurringManager
          accounts={accounts}
          onClose={close}
          onNewRule={() => setModal({ type: 'ruleForm' })}
          onEditRule={(rule) => setModal({ type: 'ruleForm', rule })}
        />
      )}
      {modal.type === 'ruleForm' && (
        <RecurringRuleForm
          accounts={accounts}
          existingRule={modal.rule}
          defaultAccountId={singleAccountId}
          onClose={close}
        />
      )}
      {modal.type === 'bankSync' && <BankSyncModal accounts={accounts} onClose={close} />}
      {modal.type === 'settings' && <SettingsModal onClose={close} section={modal.section} onManageAccounts={() => setModal({ type: 'accounts' })} />}
    </div>
    </SearchHighlightContext.Provider>
  );
}
