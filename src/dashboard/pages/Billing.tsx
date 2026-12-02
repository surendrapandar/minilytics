import { useEffect, useState } from 'react';
import { BackButton } from '../components/BackButton';
import { navigate, useMe } from '../App';
import { Logo } from '../components/Logo';
import { api } from '../lib/api';
import { getLocale, tf, useT } from '../lib/i18n';
import { usePlan } from './Landing';

/** Cheaper way in for people who want to try it first. Lifetime stays the highlighted choice. */
function MonthlyOption({ price, lifetime }: { price: string; lifetime: string }) {
  const t = useT();
  const months = Math.ceil(Number(lifetime.replace(/[^\d.]/g, '')) / Number(price.replace(/[^\d.]/g, '')));
  return (
    <div className="mt-6 border-t border-stone-100 pt-5">
      <div className="flex items-baseline justify-between">
        <span className="font-medium">{t('bill.payMonthly')}</span>
        <span>
          <span className="text-xl font-semibold">{price}</span>
          <span className="text-stone-500">{t('bill.perMonth')}</span>
        </span>
      </div>
      <p className="mt-1 text-sm text-stone-500">
        {t('bill.samePlan')}{Number.isFinite(months) && months > 1 ? ` ${tf('bill.paysForItself', { months })}` : ''}
      </p>
      <a
        href="/api/billing/checkout?plan=monthly"
        className="btn mt-3 h-11 w-full"
        data-ml-goal="checkout_click"
        data-ml-goal-plan="monthly"
        data-ml-goal-price={price}
      >
        {tf('bill.startMonthly', { price })}
      </a>
    </div>
  );
}

export function Billing() {
  const t = useT();
  const { me, refresh } = useMe();
  const plan = usePlan();
  const user = me.user!;
  const justPaid = new URLSearchParams(window.location.search).get('paid') === '1';
  const [waiting, setWaiting] = useState(justPaid && !user.paid);
  const [timedOut, setTimedOut] = useState(false);

  // Dodo sends people back before its webhook may have arrived; keep checking for a minute or two.
  useEffect(() => {
    if (!waiting) return;
    let tries = 0;
    const t = setInterval(async () => {
      tries++;
      const m = await refresh();
      if (m.user?.paid) {
        clearInterval(t);
        setWaiting(false);
        navigate('/');
      } else if (tries > 40) {
        clearInterval(t);
        setWaiting(false);
        setTimedOut(true);
      }
    }, 3000);
    return () => clearInterval(t);
  }, [waiting, refresh]);

  async function logout() {
    await api('/api/auth/logout', { method: 'POST' });
    window.dispatchEvent(new Event('ml:logout'));
    navigate('/');
  }

  const until = user.plan_until ? new Date(user.plan_until).toLocaleDateString(getLocale(), { day: 'numeric', month: 'short', year: 'numeric' }) : null;
  const ended = ['expired', 'failed', 'on_hold', 'paused', 'refunded', 'cancelled'].includes(user.plan_status) && !user.paid;

  return (
    <div className="mx-auto max-w-md px-4 py-10">
      <div className="flex items-center justify-between gap-2">
        {user.paid ? <BackButton /> : <Logo />}
        <button className="btn" onClick={logout}>
          {t('bill.logout')}
        </button>
      </div>

      <div className="card mt-10 p-8">
        <div className="flex items-center gap-3">
          {user.avatar && <img src={user.avatar} alt="" className="h-10 w-10 rounded-full" referrerPolicy="no-referrer" />}
          <div className="min-w-0">
            <div className="truncate font-semibold">{user.name ?? user.email}</div>
            <div className="truncate text-sm text-stone-500">{user.email}</div>
          </div>
        </div>

        {user.paid ? (
          <>
            <div className="mt-6 rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
              {user.admin ? t('bill.ownerFree') : t('bill.planActive')}
              {!user.admin && (until ? (
                <> {tf('bill.accessUntil', { until })}{user.plan_status === 'cancelled' ? ` ${t('bill.cancelledSuffix')}` : t('bill.renewsSuffix')}.</>
              ) : (
                <> {t('bill.paidForLife')}</>
              ))}
            </div>
            {!user.admin && plan?.supportEmail && (
              <p className="mt-3 text-xs text-stone-500">
                {t('bill.cancelEmailPre')}{' '}
                <a className="underline" href={`mailto:${plan.supportEmail}`}>
                  {plan.supportEmail}
                </a>
                {t('bill.cancelEmailPost')}
              </p>
            )}
            <button className="btn-dark mt-6 w-full" onClick={() => navigate('/')}>
              {t('bill.goDashboard')}
            </button>
            {user.plan === 'monthly' && user.plan_status === 'active' && plan?.checkout && plan.interval === 'lifetime' && (
              <div className="mt-6 rounded-xl border border-stone-200 p-4 text-sm">
                <div className="font-medium">{tf('bill.switchLifetime', { price: plan.price })}</div>
                <p className="mt-1 text-stone-500">
                  {t('bill.payOnceStop')}{plan.supportEmail ? ` ${tf('bill.afterPayEmail', { email: plan.supportEmail })}` : ''}
                </p>
                <a
                  href="/api/billing/checkout"
                  className="btn mt-3 w-full"
                  data-ml-goal="checkout_click"
                  data-ml-goal-plan="lifetime-upgrade"
                  data-ml-goal-price={plan.price}
                >
                  {t('bill.upgradeLifetime')}
                </a>
              </div>
            )}
          </>
        ) : waiting ? (
          <div className="mt-8 text-center">
            <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-stone-200 border-t-ink" />
            <p className="mt-4 font-medium">{t('bill.confirming')}</p>
            <p className="mt-1 text-sm text-stone-500">{t('bill.confirmingDesc')}</p>
          </div>
        ) : (
          <>
            {ended && <div className="mt-6 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">{t('bill.planEnded')}</div>}
            {timedOut && (
              <div className="mt-6 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
                {t('bill.noConfirm')}
                {plan?.supportEmail ? tf('bill.noConfirmEmail', { email: plan.supportEmail }) : ''}.
              </div>
            )}
            <div className="mt-6 text-sm font-medium uppercase tracking-wider text-revenue">
              {plan?.interval === 'lifetime' ? t('bill.lifetimeDeal') : t('bill.foundingMember')}
              {plan?.monthly && <span className="ml-2 rounded-full bg-revenue px-2 py-0.5 text-[11px] text-white">{t('bill.bestValue')}</span>}
            </div>
            <div className="mt-1 flex items-baseline gap-1">
              <span className="text-4xl font-semibold">{plan?.price ?? ''}</span>
              <span className="text-stone-500">{plan ? (plan.interval === 'lifetime' ? t('bill.lifetime') : `/${plan.interval}`) : ''}</span>
            </div>
            <ul className="mt-4 space-y-1.5 text-sm">
              {[t('bill.featWebsites'), t('bill.featEvents'), t('bill.featRevenue')].map((f) => (
                <li key={f}>
                  <span className="text-emerald-600">✓</span> {f}
                </li>
              ))}
            </ul>
            {plan?.checkout ? (
              <a
                href="/api/billing/checkout"
                className="btn-dark mt-6 h-12 w-full text-base"
                data-ml-goal="checkout_click"
                data-ml-goal-plan={plan.interval === 'lifetime' ? 'lifetime' : plan.interval}
                data-ml-goal-price={plan.price}
              >
                {tf('bill.pay', { label: plan.interval === 'lifetime' ? `${plan.price} ${t('bill.lifetime')}` : `${plan.price}/${plan.interval}` })}
              </a>
            ) : (
              <p className="mt-6 text-sm text-stone-500">{t('bill.noCheckout')}</p>
            )}
            {plan?.spots && plan.spotsLeft !== null ? (
              <p className="mt-3 text-center text-xs text-stone-500">
                {tf('bill.spotsLeft', { left: plan.spotsLeft, total: plan.spots })}{plan.nextPrice ? tf('bill.spotsLeftThen', { next: plan.nextPrice }) : ''}
              </p>
            ) : null}
            {plan?.monthly && <MonthlyOption price={plan.monthly.price} lifetime={plan.price} />}
          </>
        )}
      </div>
      <p className="mt-6 text-center text-xs text-stone-400">
        <a href="/terms">{t('bill.terms')}</a> · <a href="/privacy">{t('bill.privacy')}</a> · <a href="/refund">{t('bill.refunds')}</a>
      </p>
    </div>
  );
}
