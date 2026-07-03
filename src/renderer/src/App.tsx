import { ErrorBoundary } from './components/ErrorBoundary'
import { TopBar } from './components/TopBar'
import { ReportTable } from './components/ReportTable'
import { DetailsModal } from './components/DetailsModal'
import { NoticeModal } from './components/NoticeModal'
import styles from './App.module.css'

export function App() {
  return (
    <ErrorBoundary>
      <div className={styles.layout}>
        <TopBar />
        <ReportTable />
        <DetailsModal />
        <NoticeModal />
      </div>
    </ErrorBoundary>
  )
}
