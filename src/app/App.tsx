import { Route, Switch } from 'wouter';
import Home from './Home';

export default function App() {
  return (
    <Switch>
      <Route path="/" component={Home} />
    </Switch>
  );
}
