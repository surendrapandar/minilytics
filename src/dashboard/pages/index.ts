import { lazyPart } from '../lib/lazyPart';

// Each page is its own file, so the homepage and the login don't download the dashboard, nor the dashboard Settings.
export const Account = lazyPart(() => import('./Account').then((m) => m.Account));
export const Billing = lazyPart(() => import('./Billing').then((m) => m.Billing));
export const Dashboard = lazyPart(() => import('./Dashboard').then((m) => m.Dashboard));
export const SharedDashboard = lazyPart(() => import('./Dashboard').then((m) => m.SharedDashboard));
export const Landing = lazyPart(() => import('./Landing').then((m) => m.Landing));
export const Legal = lazyPart(() => import('./Legal').then((m) => m.Legal));
export const Login = lazyPart(() => import('./Login').then((m) => m.Login));
export const Settings = lazyPart(() => import('./Settings').then((m) => m.Settings));
export const Sites = lazyPart(() => import('./Sites').then((m) => m.Sites));
