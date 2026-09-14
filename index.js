import {AppRegistry} from 'react-native';
import App from './App';

const componentNames = ['2026090914160001'];

componentNames.forEach(componentName => {
  AppRegistry.registerComponent(componentName, () => App);
});
